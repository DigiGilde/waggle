"""Unit tests for waggle.services.auth_service.

Covers user upsert, OIDC session creation, refresh-on-due (success, invalid_grant,
network failures, missing metadata, token rotation) and best-effort revocation.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest

from waggle.config import get_settings
from waggle.crypto import decrypt_oidc_token, encrypt_oidc_token
from waggle.models import OidcSession, User
from waggle.services import auth_service


@pytest.fixture
def settings_for_auth():
    """Settings stub with OIDC configured + a real secret_key from env."""
    from pydantic import SecretStr

    s = MagicMock()
    real = get_settings()
    s.secret_key = real.secret_key
    # Explicitly set to empty SecretStr so the MagicMock auto-attribute does
    # not trigger the MultiFernet path in decrypt helpers.
    s.secret_key_legacy = SecretStr("")
    s.oidc_issuer = "https://kc.example.com/realms/waggle"
    s.oidc_client_id = "waggle-app"
    secret_value = MagicMock()
    secret_value.get_secret_value.return_value = "client-secret-123"
    s.oidc_client_secret = secret_value
    return s


# ---------------------------------------------------------------------------
# upsert_user_from_claims
# ---------------------------------------------------------------------------


async def test_upsert_user_creates_new_user(session) -> None:
    claims = {"sub": "kc-sub-new", "email": "fresh@example.com"}
    user = await auth_service.upsert_user_from_claims(session, claims)
    assert user.id is not None
    assert user.oidc_sub == "kc-sub-new"
    assert user.email == "fresh@example.com"
    assert user.terms_accepted_at is None  # new users still need to accept


async def test_upsert_user_updates_email_when_changed(session) -> None:
    first = await auth_service.upsert_user_from_claims(
        session, {"sub": "kc-sub-x", "email": "old@example.com"}
    )
    same = await auth_service.upsert_user_from_claims(
        session, {"sub": "kc-sub-x", "email": "new@example.com"}
    )
    assert same.id == first.id
    assert same.email == "new@example.com"


async def test_upsert_user_keeps_email_when_claim_missing(session) -> None:
    await auth_service.upsert_user_from_claims(
        session, {"sub": "kc-sub-y", "email": "kept@example.com"}
    )
    same = await auth_service.upsert_user_from_claims(session, {"sub": "kc-sub-y"})
    assert same.email == "kept@example.com"


async def test_upsert_user_keeps_email_when_claim_empty(session) -> None:
    """Empty-string email from IdP must NOT clobber a previously-known address."""
    await auth_service.upsert_user_from_claims(
        session, {"sub": "kc-sub-z", "email": "kept@example.com"}
    )
    same = await auth_service.upsert_user_from_claims(session, {"sub": "kc-sub-z", "email": ""})
    assert same.email == "kept@example.com"


# ---------------------------------------------------------------------------
# create_oidc_session
# ---------------------------------------------------------------------------


async def test_create_oidc_session_encrypts_all_three_tokens(session) -> None:
    user = User(oidc_sub="kc-create-1", email="c1@example.com")
    session.add(user)
    await session.flush()

    settings = get_settings()
    secret = settings.secret_key.get_secret_value()
    expires = datetime.now(UTC) + timedelta(hours=1)

    oidc_session = await auth_service.create_oidc_session(
        session=session,
        user=user,
        refresh_token="rt-plain",
        access_token="at-plain",
        id_token="it-plain",
        expires_at=expires,
        secret_key=secret,
    )

    # Stored values are not the plain strings.
    assert oidc_session.refresh_token_encrypted != b"rt-plain"
    assert oidc_session.access_token_encrypted != b"at-plain"
    assert oidc_session.id_token_encrypted != b"it-plain"

    # And round-trip cleanly through decrypt.
    assert decrypt_oidc_token(oidc_session.refresh_token_encrypted, secret) == "rt-plain"
    assert decrypt_oidc_token(oidc_session.access_token_encrypted, secret) == "at-plain"
    assert decrypt_oidc_token(oidc_session.id_token_encrypted, secret) == "it-plain"


# ---------------------------------------------------------------------------
# refresh_session_if_due
# ---------------------------------------------------------------------------


def _build_oidc_session(
    user: User, secret: str, *, expires_in_seconds: int, naive: bool = False
) -> OidcSession:
    expires = datetime.now(UTC) + timedelta(seconds=expires_in_seconds)
    if naive:
        expires = expires.replace(tzinfo=None)
    return OidcSession(
        user_id=user.id,
        refresh_token_encrypted=encrypt_oidc_token("rt-old", secret),
        access_token_encrypted=encrypt_oidc_token("at-old", secret),
        id_token_encrypted=encrypt_oidc_token("it-old", secret),
        expires_at=expires,
    )


async def test_refresh_returns_true_when_still_fresh(session, settings_for_auth) -> None:
    user = User(oidc_sub="kc-fresh", email="f@example.com")
    session.add(user)
    await session.flush()
    secret = settings_for_auth.secret_key.get_secret_value()
    oidc_session = _build_oidc_session(user, secret, expires_in_seconds=3600)
    session.add(oidc_session)
    await session.flush()

    ok = await auth_service.refresh_session_if_due(session, oidc_session, settings_for_auth)
    assert ok is True
    # Tokens unchanged.
    assert decrypt_oidc_token(oidc_session.refresh_token_encrypted, secret) == "rt-old"


async def test_refresh_handles_naive_expires_at(session, settings_for_auth) -> None:
    """Legacy rows may store naive datetimes; refresh must compare correctly."""
    user = User(oidc_sub="kc-naive", email="n@example.com")
    session.add(user)
    await session.flush()
    secret = settings_for_auth.secret_key.get_secret_value()
    oidc_session = _build_oidc_session(user, secret, expires_in_seconds=3600, naive=True)
    session.add(oidc_session)
    await session.flush()

    ok = await auth_service.refresh_session_if_due(session, oidc_session, settings_for_auth)
    assert ok is True


async def test_refresh_returns_false_when_metadata_unavailable(session, settings_for_auth) -> None:
    user = User(oidc_sub="kc-no-meta", email="nm@example.com")
    session.add(user)
    await session.flush()
    secret = settings_for_auth.secret_key.get_secret_value()
    oidc_session = _build_oidc_session(user, secret, expires_in_seconds=10)
    session.add(oidc_session)
    await session.flush()

    with patch("waggle.integrations.oidc.get_oidc_metadata", new_callable=AsyncMock) as mock_meta:
        mock_meta.return_value = None
        ok = await auth_service.refresh_session_if_due(session, oidc_session, settings_for_auth)
    assert ok is False


async def test_refresh_returns_false_when_token_endpoint_missing(
    session, settings_for_auth
) -> None:
    user = User(oidc_sub="kc-no-tep", email="nt@example.com")
    session.add(user)
    await session.flush()
    secret = settings_for_auth.secret_key.get_secret_value()
    oidc_session = _build_oidc_session(user, secret, expires_in_seconds=10)
    session.add(oidc_session)
    await session.flush()

    with patch("waggle.integrations.oidc.get_oidc_metadata", new_callable=AsyncMock) as mock_meta:
        mock_meta.return_value = {"issuer": "https://kc.example.com"}  # no token_endpoint
        ok = await auth_service.refresh_session_if_due(session, oidc_session, settings_for_auth)
    assert ok is False


async def test_refresh_returns_false_on_http_error(session, settings_for_auth) -> None:
    user = User(oidc_sub="kc-http-err", email="he@example.com")
    session.add(user)
    await session.flush()
    secret = settings_for_auth.secret_key.get_secret_value()
    oidc_session = _build_oidc_session(user, secret, expires_in_seconds=10)
    session.add(oidc_session)
    await session.flush()

    with (
        patch("waggle.integrations.oidc.get_oidc_metadata", new_callable=AsyncMock) as mock_meta,
        patch("httpx.AsyncClient") as mock_client_cls,
    ):
        mock_meta.return_value = {"token_endpoint": "https://kc.example.com/token"}
        mock_client = AsyncMock()
        mock_client.__aenter__.return_value = mock_client
        mock_client.__aexit__.return_value = None
        mock_client.post.side_effect = httpx.ConnectError("connection refused")
        mock_client_cls.return_value = mock_client

        ok = await auth_service.refresh_session_if_due(session, oidc_session, settings_for_auth)
    assert ok is False


async def _refresh_with_mock_response(session, settings_for_auth, response_mock) -> bool:
    user = User(oidc_sub=f"kc-{id(response_mock)}", email="x@example.com")
    session.add(user)
    await session.flush()
    secret = settings_for_auth.secret_key.get_secret_value()
    oidc_session = _build_oidc_session(user, secret, expires_in_seconds=10)
    session.add(oidc_session)
    await session.flush()

    with (
        patch("waggle.integrations.oidc.get_oidc_metadata", new_callable=AsyncMock) as mock_meta,
        patch("httpx.AsyncClient") as mock_client_cls,
    ):
        mock_meta.return_value = {"token_endpoint": "https://kc.example.com/token"}
        mock_client = AsyncMock()
        mock_client.__aenter__.return_value = mock_client
        mock_client.__aexit__.return_value = None
        mock_client.post.return_value = response_mock
        mock_client_cls.return_value = mock_client

        return await auth_service.refresh_session_if_due(session, oidc_session, settings_for_auth)


async def test_refresh_returns_false_on_invalid_grant(session, settings_for_auth) -> None:
    resp = MagicMock()
    resp.status_code = 400
    resp.headers = {"content-type": "application/json"}
    resp.json.return_value = {"error": "invalid_grant"}
    resp.is_success = False
    ok = await _refresh_with_mock_response(session, settings_for_auth, resp)
    assert ok is False


async def test_refresh_returns_false_on_other_400(session, settings_for_auth) -> None:
    resp = MagicMock()
    resp.status_code = 400
    resp.headers = {"content-type": "application/json"}
    resp.json.return_value = {"error": "unauthorized_client"}
    resp.is_success = False
    ok = await _refresh_with_mock_response(session, settings_for_auth, resp)
    assert ok is False


async def test_refresh_returns_false_on_400_non_json(session, settings_for_auth) -> None:
    resp = MagicMock()
    resp.status_code = 400
    resp.headers = {"content-type": "text/plain"}
    resp.is_success = False
    ok = await _refresh_with_mock_response(session, settings_for_auth, resp)
    assert ok is False


async def test_refresh_returns_false_on_500(session, settings_for_auth) -> None:
    resp = MagicMock()
    resp.status_code = 500
    resp.headers = {}
    resp.is_success = False
    ok = await _refresh_with_mock_response(session, settings_for_auth, resp)
    assert ok is False


async def test_refresh_rotates_tokens_on_success(session, settings_for_auth) -> None:
    user = User(oidc_sub="kc-rotate", email="r@example.com")
    session.add(user)
    await session.flush()
    secret = settings_for_auth.secret_key.get_secret_value()
    oidc_session = _build_oidc_session(user, secret, expires_in_seconds=10)
    session.add(oidc_session)
    await session.flush()

    resp = MagicMock()
    resp.status_code = 200
    resp.is_success = True
    resp.headers = {}
    resp.json.return_value = {
        "access_token": "at-NEW",
        "refresh_token": "rt-NEW",
        "id_token": "it-NEW",
        "expires_in": 600,
    }

    with (
        patch("waggle.integrations.oidc.get_oidc_metadata", new_callable=AsyncMock) as mock_meta,
        patch("httpx.AsyncClient") as mock_client_cls,
    ):
        mock_meta.return_value = {"token_endpoint": "https://kc.example.com/token"}
        mock_client = AsyncMock()
        mock_client.__aenter__.return_value = mock_client
        mock_client.__aexit__.return_value = None
        mock_client.post.return_value = resp
        mock_client_cls.return_value = mock_client

        ok = await auth_service.refresh_session_if_due(session, oidc_session, settings_for_auth)
    assert ok is True
    assert decrypt_oidc_token(oidc_session.access_token_encrypted, secret) == "at-NEW"
    assert decrypt_oidc_token(oidc_session.refresh_token_encrypted, secret) == "rt-NEW"
    assert decrypt_oidc_token(oidc_session.id_token_encrypted, secret) == "it-NEW"


async def test_refresh_keeps_old_refresh_token_when_not_rotated(session, settings_for_auth) -> None:
    """Some IdPs do not return a new refresh_token; the old one must be preserved."""
    user = User(oidc_sub="kc-no-rotate", email="nr@example.com")
    session.add(user)
    await session.flush()
    secret = settings_for_auth.secret_key.get_secret_value()
    oidc_session = _build_oidc_session(user, secret, expires_in_seconds=10)
    session.add(oidc_session)
    await session.flush()

    resp = MagicMock()
    resp.status_code = 200
    resp.is_success = True
    resp.headers = {}
    resp.json.return_value = {
        "access_token": "at-NEW2",
        "expires_in": 300,
    }  # no refresh_token, no id_token

    with (
        patch("waggle.integrations.oidc.get_oidc_metadata", new_callable=AsyncMock) as mock_meta,
        patch("httpx.AsyncClient") as mock_client_cls,
    ):
        mock_meta.return_value = {"token_endpoint": "https://kc.example.com/token"}
        mock_client = AsyncMock()
        mock_client.__aenter__.return_value = mock_client
        mock_client.__aexit__.return_value = None
        mock_client.post.return_value = resp
        mock_client_cls.return_value = mock_client

        ok = await auth_service.refresh_session_if_due(session, oidc_session, settings_for_auth)
    assert ok is True
    # refresh_token preserved.
    assert decrypt_oidc_token(oidc_session.refresh_token_encrypted, secret) == "rt-old"
    # id_token preserved (the empty string fallback would not overwrite if not provided).
    assert decrypt_oidc_token(oidc_session.id_token_encrypted, secret) == "it-old"
    # access_token rotated.
    assert decrypt_oidc_token(oidc_session.access_token_encrypted, secret) == "at-NEW2"


# ---------------------------------------------------------------------------
# revoke_oidc_session
# ---------------------------------------------------------------------------


async def test_revoke_short_circuits_when_metadata_missing(session, settings_for_auth) -> None:
    user = User(oidc_sub="kc-rv-meta", email="r1@example.com")
    session.add(user)
    await session.flush()
    secret = settings_for_auth.secret_key.get_secret_value()
    oidc_session = _build_oidc_session(user, secret, expires_in_seconds=3600)

    with patch("waggle.integrations.oidc.get_oidc_metadata", new_callable=AsyncMock) as mock_meta:
        mock_meta.return_value = None
        # Should not raise.
        await auth_service.revoke_oidc_session(oidc_session, settings_for_auth)


async def test_revoke_short_circuits_without_revocation_endpoint(
    session, settings_for_auth
) -> None:
    user = User(oidc_sub="kc-rv-noend", email="r2@example.com")
    session.add(user)
    await session.flush()
    secret = settings_for_auth.secret_key.get_secret_value()
    oidc_session = _build_oidc_session(user, secret, expires_in_seconds=3600)

    with patch("waggle.integrations.oidc.get_oidc_metadata", new_callable=AsyncMock) as mock_meta:
        mock_meta.return_value = {"issuer": "https://kc.example.com"}
        await auth_service.revoke_oidc_session(oidc_session, settings_for_auth)


async def test_revoke_calls_endpoint_for_both_tokens(session, settings_for_auth) -> None:
    user = User(oidc_sub="kc-rv-ok", email="r3@example.com")
    session.add(user)
    await session.flush()
    secret = settings_for_auth.secret_key.get_secret_value()
    oidc_session = _build_oidc_session(user, secret, expires_in_seconds=3600)

    posts: list[tuple[str, dict]] = []

    class FakeResp:
        is_success = True
        status_code = 200

    with (
        patch("waggle.integrations.oidc.get_oidc_metadata", new_callable=AsyncMock) as mock_meta,
        patch("httpx.AsyncClient") as mock_client_cls,
    ):
        mock_meta.return_value = {"revocation_endpoint": "https://kc.example.com/revoke"}
        mock_client = AsyncMock()
        mock_client.__aenter__.return_value = mock_client
        mock_client.__aexit__.return_value = None

        async def fake_post(url, data):
            posts.append((url, data))
            return FakeResp()

        mock_client.post.side_effect = fake_post
        mock_client_cls.return_value = mock_client

        await auth_service.revoke_oidc_session(oidc_session, settings_for_auth)

    assert len(posts) == 2
    hints = {data["token_type_hint"] for _, data in posts}
    assert hints == {"refresh_token", "access_token"}


async def test_revoke_logs_non_success_response(session, settings_for_auth) -> None:
    user = User(oidc_sub="kc-rv-bad", email="r4@example.com")
    session.add(user)
    await session.flush()
    secret = settings_for_auth.secret_key.get_secret_value()
    oidc_session = _build_oidc_session(user, secret, expires_in_seconds=3600)

    class BadResp:
        is_success = False
        status_code = 502

    with (
        patch("waggle.integrations.oidc.get_oidc_metadata", new_callable=AsyncMock) as mock_meta,
        patch("httpx.AsyncClient") as mock_client_cls,
    ):
        mock_meta.return_value = {"revocation_endpoint": "https://kc.example.com/revoke"}
        mock_client = AsyncMock()
        mock_client.__aenter__.return_value = mock_client
        mock_client.__aexit__.return_value = None
        mock_client.post.return_value = BadResp()
        mock_client_cls.return_value = mock_client

        # Must not raise even on 502.
        await auth_service.revoke_oidc_session(oidc_session, settings_for_auth)


async def test_revoke_swallows_http_error_per_token(session, settings_for_auth) -> None:
    user = User(oidc_sub="kc-rv-net", email="r5@example.com")
    session.add(user)
    await session.flush()
    secret = settings_for_auth.secret_key.get_secret_value()
    oidc_session = _build_oidc_session(user, secret, expires_in_seconds=3600)

    with (
        patch("waggle.integrations.oidc.get_oidc_metadata", new_callable=AsyncMock) as mock_meta,
        patch("httpx.AsyncClient") as mock_client_cls,
    ):
        mock_meta.return_value = {"revocation_endpoint": "https://kc.example.com/revoke"}
        mock_client = AsyncMock()
        mock_client.__aenter__.return_value = mock_client
        mock_client.__aexit__.return_value = None
        mock_client.post.side_effect = httpx.ConnectError("net down")
        mock_client_cls.return_value = mock_client

        # Should not propagate the network error.
        await auth_service.revoke_oidc_session(oidc_session, settings_for_auth)


async def test_revoke_skips_when_decryption_fails_for_both(session, settings_for_auth) -> None:
    """Tampered ciphertext on both tokens -> nothing to revoke -> short-circuit."""
    user = User(oidc_sub="kc-rv-tamper", email="r6@example.com")
    session.add(user)
    await session.flush()
    oidc_session = OidcSession(
        user_id=user.id,
        refresh_token_encrypted=b"garbage-not-fernet",
        access_token_encrypted=b"also-garbage",
        id_token_encrypted=b"id-garbage",
        expires_at=datetime.now(UTC) + timedelta(hours=1),
    )

    posts: list = []

    with (
        patch("waggle.integrations.oidc.get_oidc_metadata", new_callable=AsyncMock) as mock_meta,
        patch("httpx.AsyncClient") as mock_client_cls,
    ):
        mock_meta.return_value = {"revocation_endpoint": "https://kc.example.com/revoke"}
        mock_client = AsyncMock()
        mock_client.__aenter__.return_value = mock_client
        mock_client.__aexit__.return_value = None
        mock_client.post.side_effect = lambda *a, **kw: posts.append((a, kw))
        mock_client_cls.return_value = mock_client

        await auth_service.revoke_oidc_session(oidc_session, settings_for_auth)

    # No revocation calls were attempted because both decryptions failed.
    assert posts == []
