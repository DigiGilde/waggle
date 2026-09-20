"""Integration tests for POST /api/auth/backchannel-logout.

Covers the full OIDC Back-Channel Logout spec (section 2.4, 2.5, 2.6):
- Happy path: valid logout_token with sid -> session deleted, 200 returned.
- Happy path: valid logout_token with sub only -> all user sessions deleted.
- Signature validation failures -> 400.
- Claim validation failures (wrong iss, aud, nonce, events, expired iat) -> 400.
- Replay (same jti twice) -> 400.
- Unknown sid -> 200 (idempotent), no DB change.
- CSRF bypass: no Origin header and wrong Origin both accepted.
- jti cache pruning of old entries.
"""

from __future__ import annotations

import time
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, patch

import pytest
import pytest_asyncio
from authlib.jose import JsonWebKey, RSAKey
from authlib.jose import jwt as authlib_jwt
from cryptography.hazmat.backends import default_backend
from cryptography.hazmat.primitives.asymmetric import rsa
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select, text

from tests.conftest import test_schema_name as schema_name
from waggle.config import get_settings
from waggle.crypto import encrypt_oidc_token
from waggle.models import OidcSession, User
from waggle.models.base import utcnow

ISSUER = "https://keycloak.example.com/realms/waggle"
CLIENT_ID = "waggle-test"

# ---------------------------------------------------------------------------
# Module-level RSA key pair (expensive to generate; reused across tests)
# ---------------------------------------------------------------------------


@pytest.fixture(scope="module")
def rsa_keys():
    private_key = rsa.generate_private_key(
        public_exponent=65537, key_size=2048, backend=default_backend()
    )
    private_jwk = RSAKey.import_key(private_key)
    public_jwk = RSAKey.import_key(private_key.public_key())
    jwks = JsonWebKey.import_key_set({"keys": [public_jwk.as_dict()]})
    return private_jwk, jwks


# A second key pair used for "wrong key" / invalid-signature tests.
@pytest.fixture(scope="module")
def rsa_keys_wrong():
    private_key = rsa.generate_private_key(
        public_exponent=65537, key_size=2048, backend=default_backend()
    )
    return RSAKey.import_key(private_key)


# ---------------------------------------------------------------------------
# Helper: build a logout token
# ---------------------------------------------------------------------------


def _make_logout_token(
    private_jwk,
    *,
    iss: str = ISSUER,
    aud: str = CLIENT_ID,
    sub: str | None = "user-sub-001",
    sid: str | None = "keycloak-sid-abc",
    jti: str = "unique-jti-001",
    iat: int | None = None,
    include_nonce: bool = False,
    events: object = None,
) -> str:
    """Sign and return a logout token JWT with the given claims."""
    now = int(time.time())
    payload: dict = {
        "iss": iss,
        "aud": aud,
        "iat": iat if iat is not None else now,
        "jti": jti,
        "events": (
            events
            if events is not None
            else {"http://schemas.openid.net/event/backchannel-logout": {}}
        ),
    }
    if sub is not None:
        payload["sub"] = sub
    if sid is not None:
        payload["sid"] = sid
    if include_nonce:
        payload["nonce"] = "should-not-be-here"
    token_bytes = authlib_jwt.encode({"alg": "RS256"}, payload, private_jwk)
    return token_bytes.decode("utf-8") if isinstance(token_bytes, bytes) else token_bytes


# ---------------------------------------------------------------------------
# Fixtures: test user + OIDC session
# ---------------------------------------------------------------------------


@pytest_asyncio.fixture
async def bl_user(session) -> User:
    """A real user with accepted terms for backchannel-logout tests."""
    user = User(
        oidc_sub="bl-test-sub-001",
        email="bluser@example.com",
        terms_accepted_at=utcnow(),
        terms_version=1,
    )
    session.add(user)
    await session.flush()
    return user


@pytest_asyncio.fixture
async def bl_oidc_session(session, bl_user) -> OidcSession:
    """An OidcSession with a known keycloak_sid for bl_user."""
    settings = get_settings()
    secret_key = settings.secret_key.get_secret_value()
    expires_at = datetime.now(UTC) + timedelta(hours=1)
    oidc_session = OidcSession(
        user_id=bl_user.id,
        refresh_token_encrypted=encrypt_oidc_token("refresh", secret_key),
        access_token_encrypted=encrypt_oidc_token("access", secret_key),
        id_token_encrypted=encrypt_oidc_token("id", secret_key),
        expires_at=expires_at,
        keycloak_sid="keycloak-sid-abc",
    )
    session.add(oidc_session)
    await session.flush()
    return oidc_session


# ---------------------------------------------------------------------------
# Settings override helper
# ---------------------------------------------------------------------------


def _override_oidc_settings(app, monkeypatch):
    """Override WAGGLE_OIDC_ISSUER and WAGGLE_OIDC_CLIENT_ID in settings_dep."""
    monkeypatch.setenv("WAGGLE_OIDC_ISSUER", ISSUER)
    monkeypatch.setenv("WAGGLE_OIDC_CLIENT_ID", CLIENT_ID)
    get_settings.cache_clear()

    # Override the settings dependency so the app uses patched settings.
    from waggle.api.deps import settings_dep

    patched_settings = get_settings()
    app.dependency_overrides[settings_dep] = lambda: patched_settings
    return patched_settings


# ---------------------------------------------------------------------------
# Happy path: valid token with sid -> session deleted, 200
# ---------------------------------------------------------------------------


async def test_backchannel_logout_happy_path_sid(
    app_with_session, session, rsa_keys, bl_oidc_session, bl_user, monkeypatch
):
    """Valid logout_token with matching sid deletes the OidcSession, returns 200."""
    private_jwk, jwks = rsa_keys
    _override_oidc_settings(app_with_session, monkeypatch)
    token = _make_logout_token(private_jwk, sid="keycloak-sid-abc", jti="jti-happy-sid-001")

    with patch("waggle.api.auth.get_jwks", new_callable=AsyncMock, return_value=jwks):
        async with AsyncClient(
            transport=ASGITransport(app=app_with_session),
            base_url="http://testserver",
        ) as c:
            r = await c.post(
                "/api/auth/backchannel-logout",
                content=f"logout_token={token}",
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            )

    assert r.status_code == 200
    assert r.headers.get("cache-control") == "no-store"

    # Session must be gone.
    remaining = (
        await session.execute(
            select(OidcSession).where(OidcSession.keycloak_sid == "keycloak-sid-abc")
        )
    ).scalar_one_or_none()
    assert remaining is None


# ---------------------------------------------------------------------------
# Happy path: valid token with sub only -> all user sessions deleted
# ---------------------------------------------------------------------------


async def test_backchannel_logout_happy_path_sub_only(
    app_with_session, session, rsa_keys, bl_user, monkeypatch
):
    """Valid logout_token with sub (no sid) deletes all sessions for that user."""
    private_jwk, jwks = rsa_keys
    _override_oidc_settings(app_with_session, monkeypatch)

    # Create two sessions for this user.
    settings = get_settings()
    sk = settings.secret_key.get_secret_value()
    expires_at = datetime.now(UTC) + timedelta(hours=1)
    for _ in range(2):
        s = OidcSession(
            user_id=bl_user.id,
            refresh_token_encrypted=encrypt_oidc_token("refresh", sk),
            access_token_encrypted=encrypt_oidc_token("access", sk),
            id_token_encrypted=encrypt_oidc_token("id", sk),
            expires_at=expires_at,
        )
        session.add(s)
    await session.flush()

    token = _make_logout_token(
        private_jwk,
        sub=bl_user.oidc_sub,
        sid=None,
        jti="jti-happy-sub-only-001",
    )
    with patch("waggle.api.auth.get_jwks", new_callable=AsyncMock, return_value=jwks):
        async with AsyncClient(
            transport=ASGITransport(app=app_with_session),
            base_url="http://testserver",
        ) as c:
            r = await c.post(
                "/api/auth/backchannel-logout",
                content=f"logout_token={token}",
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            )

    assert r.status_code == 200
    remaining = (
        (await session.execute(select(OidcSession).where(OidcSession.user_id == bl_user.id)))
        .scalars()
        .all()
    )
    assert remaining == []


# ---------------------------------------------------------------------------
# Invalid signature -> 400, session stays
# ---------------------------------------------------------------------------


async def test_backchannel_logout_invalid_signature(
    app_with_session, session, rsa_keys, rsa_keys_wrong, bl_oidc_session, monkeypatch
):
    """Token signed with wrong key -> 400. OidcSession must remain."""
    _, jwks = rsa_keys
    _override_oidc_settings(app_with_session, monkeypatch)
    token = _make_logout_token(rsa_keys_wrong, sid="keycloak-sid-abc", jti="jti-bad-sig-001")

    with patch("waggle.api.auth.get_jwks", new_callable=AsyncMock, return_value=jwks):
        async with AsyncClient(
            transport=ASGITransport(app=app_with_session),
            base_url="http://testserver",
        ) as c:
            r = await c.post(
                "/api/auth/backchannel-logout",
                content=f"logout_token={token}",
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            )

    assert r.status_code == 400
    # Session must still exist.
    still_there = (
        await session.execute(
            select(OidcSession).where(OidcSession.keycloak_sid == "keycloak-sid-abc")
        )
    ).scalar_one_or_none()
    assert still_there is not None


# ---------------------------------------------------------------------------
# Wrong issuer -> 400
# ---------------------------------------------------------------------------


async def test_backchannel_logout_wrong_issuer(
    app_with_session, session, rsa_keys, bl_oidc_session, monkeypatch
):
    private_jwk, jwks = rsa_keys
    _override_oidc_settings(app_with_session, monkeypatch)
    token = _make_logout_token(
        private_jwk,
        iss="https://evil.example.com/realms/x",
        jti="jti-wrong-iss-001",
    )
    with patch("waggle.api.auth.get_jwks", new_callable=AsyncMock, return_value=jwks):
        async with AsyncClient(
            transport=ASGITransport(app=app_with_session),
            base_url="http://testserver",
        ) as c:
            r = await c.post(
                "/api/auth/backchannel-logout",
                content=f"logout_token={token}",
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            )
    assert r.status_code == 400


# ---------------------------------------------------------------------------
# Wrong audience -> 400
# ---------------------------------------------------------------------------


async def test_backchannel_logout_wrong_audience(
    app_with_session, session, rsa_keys, bl_oidc_session, monkeypatch
):
    private_jwk, jwks = rsa_keys
    _override_oidc_settings(app_with_session, monkeypatch)
    token = _make_logout_token(
        private_jwk,
        aud="some-other-client",
        jti="jti-wrong-aud-001",
    )
    with patch("waggle.api.auth.get_jwks", new_callable=AsyncMock, return_value=jwks):
        async with AsyncClient(
            transport=ASGITransport(app=app_with_session),
            base_url="http://testserver",
        ) as c:
            r = await c.post(
                "/api/auth/backchannel-logout",
                content=f"logout_token={token}",
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            )
    assert r.status_code == 400


# ---------------------------------------------------------------------------
# Token with nonce claim -> 400
# ---------------------------------------------------------------------------


async def test_backchannel_logout_nonce_claim_rejected(
    app_with_session, session, rsa_keys, bl_oidc_session, monkeypatch
):
    """Per spec, a logout_token MUST NOT contain a nonce claim."""
    private_jwk, jwks = rsa_keys
    _override_oidc_settings(app_with_session, monkeypatch)
    token = _make_logout_token(
        private_jwk,
        include_nonce=True,
        jti="jti-nonce-001",
    )
    with patch("waggle.api.auth.get_jwks", new_callable=AsyncMock, return_value=jwks):
        async with AsyncClient(
            transport=ASGITransport(app=app_with_session),
            base_url="http://testserver",
        ) as c:
            r = await c.post(
                "/api/auth/backchannel-logout",
                content=f"logout_token={token}",
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            )
    assert r.status_code == 400


# ---------------------------------------------------------------------------
# Token without events claim -> 400
# ---------------------------------------------------------------------------


async def test_backchannel_logout_no_events_claim(
    app_with_session, session, rsa_keys, bl_oidc_session, monkeypatch
):
    private_jwk, jwks = rsa_keys
    _override_oidc_settings(app_with_session, monkeypatch)
    token = _make_logout_token(
        private_jwk,
        events={},  # Empty events dict - missing the required key.
        jti="jti-no-events-001",
    )
    with patch("waggle.api.auth.get_jwks", new_callable=AsyncMock, return_value=jwks):
        async with AsyncClient(
            transport=ASGITransport(app=app_with_session),
            base_url="http://testserver",
        ) as c:
            r = await c.post(
                "/api/auth/backchannel-logout",
                content=f"logout_token={token}",
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            )
    assert r.status_code == 400


# ---------------------------------------------------------------------------
# Token with wrong events key -> 400
# ---------------------------------------------------------------------------


async def test_backchannel_logout_wrong_events_key(
    app_with_session, session, rsa_keys, bl_oidc_session, monkeypatch
):
    private_jwk, jwks = rsa_keys
    _override_oidc_settings(app_with_session, monkeypatch)
    token = _make_logout_token(
        private_jwk,
        events={"http://schemas.openid.net/event/some-other-event": {}},
        jti="jti-wrong-events-001",
    )
    with patch("waggle.api.auth.get_jwks", new_callable=AsyncMock, return_value=jwks):
        async with AsyncClient(
            transport=ASGITransport(app=app_with_session),
            base_url="http://testserver",
        ) as c:
            r = await c.post(
                "/api/auth/backchannel-logout",
                content=f"logout_token={token}",
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            )
    assert r.status_code == 400


# ---------------------------------------------------------------------------
# Token with expired iat (too old) -> 400
# ---------------------------------------------------------------------------


async def test_backchannel_logout_expired_iat(
    app_with_session, session, rsa_keys, bl_oidc_session, monkeypatch
):
    """iat older than 2 minutes -> 400."""
    private_jwk, jwks = rsa_keys
    _override_oidc_settings(app_with_session, monkeypatch)
    old_iat = int(time.time()) - 200  # 200 seconds ago, exceeds the 120s window.
    token = _make_logout_token(
        private_jwk,
        iat=old_iat,
        jti="jti-expired-iat-001",
    )
    with patch("waggle.api.auth.get_jwks", new_callable=AsyncMock, return_value=jwks):
        async with AsyncClient(
            transport=ASGITransport(app=app_with_session),
            base_url="http://testserver",
        ) as c:
            r = await c.post(
                "/api/auth/backchannel-logout",
                content=f"logout_token={token}",
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            )
    assert r.status_code == 400


async def test_backchannel_logout_iat_in_future_rejected(
    app_with_session, session, rsa_keys, bl_oidc_session, monkeypatch
):
    """iat in the future is rejected (handled by authlib's claims.validate())."""
    private_jwk, jwks = rsa_keys
    _override_oidc_settings(app_with_session, monkeypatch)
    # 10 seconds in the future is enough - authlib rejects any positive offset.
    future_iat = int(time.time()) + 10
    token = _make_logout_token(
        private_jwk,
        iat=future_iat,
        jti="jti-future-iat-001",
    )
    with patch("waggle.api.auth.get_jwks", new_callable=AsyncMock, return_value=jwks):
        async with AsyncClient(
            transport=ASGITransport(app=app_with_session),
            base_url="http://testserver",
        ) as c:
            r = await c.post(
                "/api/auth/backchannel-logout",
                content=f"logout_token={token}",
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            )
    assert r.status_code == 400


# ---------------------------------------------------------------------------
# Replay protection: same jti twice -> second call returns 400
# ---------------------------------------------------------------------------


async def test_backchannel_logout_replay_rejected(app_with_session, session, rsa_keys, monkeypatch):
    """The same jti may only be processed once."""
    private_jwk, jwks = rsa_keys
    _override_oidc_settings(app_with_session, monkeypatch)

    # Create a fresh user + session so the first call succeeds cleanly.
    bl_user_replay = User(
        oidc_sub="bl-replay-sub",
        email="replay@example.com",
        terms_accepted_at=utcnow(),
        terms_version=1,
    )
    session.add(bl_user_replay)
    await session.flush()
    settings = get_settings()
    sk = settings.secret_key.get_secret_value()
    oidc_s = OidcSession(
        user_id=bl_user_replay.id,
        refresh_token_encrypted=encrypt_oidc_token("r", sk),
        access_token_encrypted=encrypt_oidc_token("a", sk),
        id_token_encrypted=encrypt_oidc_token("i", sk),
        expires_at=datetime.now(UTC) + timedelta(hours=1),
        keycloak_sid="replay-sid-001",
    )
    session.add(oidc_s)
    await session.flush()

    jti = "jti-replay-unique-001"
    token = _make_logout_token(private_jwk, sid="replay-sid-001", jti=jti)

    with patch("waggle.api.auth.get_jwks", new_callable=AsyncMock, return_value=jwks):
        async with AsyncClient(
            transport=ASGITransport(app=app_with_session),
            base_url="http://testserver",
        ) as c:
            r1 = await c.post(
                "/api/auth/backchannel-logout",
                content=f"logout_token={token}",
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            )
            r2 = await c.post(
                "/api/auth/backchannel-logout",
                content=f"logout_token={token}",
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            )

    assert r1.status_code == 200
    assert r2.status_code == 400


# ---------------------------------------------------------------------------
# Unknown sid -> 200 (idempotent), no DB change
# ---------------------------------------------------------------------------


async def test_backchannel_logout_unknown_sid_idempotent(
    app_with_session, session, rsa_keys, monkeypatch
):
    """A token with an unknown sid still returns 200 (idempotent per spec)."""
    private_jwk, jwks = rsa_keys
    _override_oidc_settings(app_with_session, monkeypatch)
    token = _make_logout_token(
        private_jwk,
        sid="totally-unknown-sid-xyz",
        jti="jti-unknown-sid-001",
    )
    with patch("waggle.api.auth.get_jwks", new_callable=AsyncMock, return_value=jwks):
        async with AsyncClient(
            transport=ASGITransport(app=app_with_session),
            base_url="http://testserver",
        ) as c:
            r = await c.post(
                "/api/auth/backchannel-logout",
                content=f"logout_token={token}",
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            )
    assert r.status_code == 200


# ---------------------------------------------------------------------------
# CSRF bypass: no Origin header is accepted
# ---------------------------------------------------------------------------


async def test_backchannel_logout_no_origin_accepted(
    app_with_session, session, rsa_keys, monkeypatch
):
    """No Origin header (server-to-server call) must not be blocked by CSRF."""
    private_jwk, jwks = rsa_keys
    _override_oidc_settings(app_with_session, monkeypatch)
    token = _make_logout_token(
        private_jwk,
        sid="some-sid-no-origin",
        jti="jti-no-origin-001",
    )
    with patch("waggle.api.auth.get_jwks", new_callable=AsyncMock, return_value=jwks):
        # Explicitly no Origin header.
        async with AsyncClient(
            transport=ASGITransport(app=app_with_session),
            base_url="http://testserver",
        ) as c:
            r = await c.post(
                "/api/auth/backchannel-logout",
                content=f"logout_token={token}",
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            )
    # Should not be 403 (CSRF); may be 200 (unknown sid) or 400 (token invalid).
    assert r.status_code != 403


# ---------------------------------------------------------------------------
# CSRF bypass: wrong Origin is also accepted (endpoint is CSRF-exempt)
# ---------------------------------------------------------------------------


async def test_backchannel_logout_wrong_origin_accepted(
    app_with_session, session, rsa_keys, monkeypatch
):
    """Wrong Origin header must not block the backchannel-logout endpoint."""
    private_jwk, jwks = rsa_keys
    _override_oidc_settings(app_with_session, monkeypatch)
    token = _make_logout_token(
        private_jwk,
        sid="some-sid-wrong-origin",
        jti="jti-wrong-origin-001",
    )
    with patch("waggle.api.auth.get_jwks", new_callable=AsyncMock, return_value=jwks):
        async with AsyncClient(
            transport=ASGITransport(app=app_with_session),
            base_url="http://testserver",
            headers={"Origin": "http://evil.example.com"},
        ) as c:
            r = await c.post(
                "/api/auth/backchannel-logout",
                content=f"logout_token={token}",
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            )
    assert r.status_code != 403


# ---------------------------------------------------------------------------
# jti DB cleanup: rows older than the retention window are pruned by the
# cleanup-runner's jti_purge_loop.
# ---------------------------------------------------------------------------


async def test_jti_purge_removes_old_rows(session) -> None:
    """purge_old_logout_jtis deletes rows past the retention window."""
    from waggle.models import OidcLogoutJti
    from waggle.services.oidc_jti_service import (
        JTI_RETENTION_SECONDS,
        purge_old_logout_jtis,
    )

    fresh = OidcLogoutJti(jti="fresh-jti", processed_at=utcnow())
    stale = OidcLogoutJti(
        jti="stale-jti",
        processed_at=utcnow() - timedelta(seconds=JTI_RETENTION_SECONDS + 60),
    )
    session.add_all([fresh, stale])
    await session.commit()

    deleted = await purge_old_logout_jtis(session)
    await session.commit()
    assert deleted == 1
    remaining = (await session.execute(select(OidcLogoutJti))).scalars().all()
    assert [r.jti for r in remaining] == ["fresh-jti"]


async def test_run_jti_purge_once(session) -> None:
    """run_jti_purge_once invokes the purge inside its own session-scope."""
    from waggle.config import get_settings
    from waggle.db import reset_engine_for_tests
    from waggle.models import OidcLogoutJti
    from waggle.services import cleanup_runner
    from waggle.services.oidc_jti_service import JTI_RETENTION_SECONDS

    # Seed via the fixture's session, then commit so the standalone session
    # opened inside run_jti_purge_once sees the rows.
    session.add(
        OidcLogoutJti(
            jti="run-once-stale",
            processed_at=utcnow() - timedelta(seconds=JTI_RETENTION_SECONDS + 60),
        )
    )
    await session.commit()

    deleted = await cleanup_runner.run_jti_purge_once()
    assert deleted >= 1

    get_settings.cache_clear()
    reset_engine_for_tests()


async def test_jti_purge_loop_runs_and_cancels(monkeypatch, tmp_path) -> None:
    """jti_purge_loop fires the purge, logs, then waits. Cancel stops it."""
    import asyncio

    from waggle.config import get_settings
    from waggle.db import get_engine, reset_engine_for_tests
    from waggle.models import Base
    from waggle.services import cleanup_runner

    monkeypatch.setenv("WAGGLE_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("WAGGLE_ALLOWED_ORIGINS", "http://localhost:5173")
    get_settings.cache_clear()
    reset_engine_for_tests()

    schema = schema_name()
    engine = get_engine()
    async with engine.begin() as conn:
        await conn.execute(text(f'CREATE SCHEMA IF NOT EXISTS "{schema}"'))
        await conn.run_sync(Base.metadata.create_all)

    purge_calls = {"n": 0}
    real_purge = cleanup_runner.purge_old_logout_jtis

    async def counting_purge(s):
        purge_calls["n"] += 1
        return await real_purge(s)

    monkeypatch.setattr(cleanup_runner, "purge_old_logout_jtis", counting_purge)
    monkeypatch.setattr(cleanup_runner, "JTI_PURGE_INTERVAL_SECONDS", 0)

    task = asyncio.create_task(cleanup_runner.jti_purge_loop())
    # Two iterations so the post-purge commit + log lines are covered.
    for _ in range(200):
        await asyncio.sleep(0.005)
        if purge_calls["n"] >= 2:
            break
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert purge_calls["n"] >= 2

    async with engine.begin() as conn:
        await conn.execute(text(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE'))
    await engine.dispose()
    reset_engine_for_tests()
    get_settings.cache_clear()


async def test_jti_purge_loop_swallows_errors(monkeypatch, tmp_path) -> None:
    """Exceptions inside the purge are logged + swallowed; loop continues."""
    import asyncio

    from waggle.config import get_settings
    from waggle.db import reset_engine_for_tests
    from waggle.services import cleanup_runner

    monkeypatch.setenv("WAGGLE_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("WAGGLE_ALLOWED_ORIGINS", "http://localhost:5173")
    get_settings.cache_clear()
    reset_engine_for_tests()

    boom_calls = {"n": 0}

    async def boom(s):
        boom_calls["n"] += 1
        raise RuntimeError("purge boom")

    monkeypatch.setattr(cleanup_runner, "purge_old_logout_jtis", boom)
    monkeypatch.setattr(cleanup_runner, "JTI_PURGE_INTERVAL_SECONDS", 0)

    task = asyncio.create_task(cleanup_runner.jti_purge_loop())
    for _ in range(200):
        await asyncio.sleep(0.005)
        if boom_calls["n"] >= 2:
            break
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert boom_calls["n"] >= 2

    reset_engine_for_tests()
    get_settings.cache_clear()


# ---------------------------------------------------------------------------
# JWKS unavailable -> 400
# ---------------------------------------------------------------------------


async def test_backchannel_logout_jwks_unavailable(
    app_with_session, session, rsa_keys, monkeypatch
):
    """When JWKS cannot be fetched, return 400."""
    private_jwk, _ = rsa_keys
    _override_oidc_settings(app_with_session, monkeypatch)
    token = _make_logout_token(private_jwk, jti="jti-no-jwks-001")

    with patch("waggle.api.auth.get_jwks", new_callable=AsyncMock, return_value=None):
        async with AsyncClient(
            transport=ASGITransport(app=app_with_session),
            base_url="http://testserver",
        ) as c:
            r = await c.post(
                "/api/auth/backchannel-logout",
                content=f"logout_token={token}",
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            )
    assert r.status_code == 400
    assert r.headers.get("cache-control") == "no-store"


# ---------------------------------------------------------------------------
# validate_logout_token edge cases: missing iat, future iat, missing jti,
# neither sub nor sid.
# ---------------------------------------------------------------------------


def test_validate_logout_token_missing_iat(rsa_keys):
    """logout token missing iat -> None."""
    from waggle.integrations.oidc import validate_logout_token

    private_jwk, jwks = rsa_keys

    # Build token without iat by constructing payload manually.
    payload = {
        "iss": ISSUER,
        "aud": CLIENT_ID,
        "jti": "jti-no-iat",
        "sub": "user-sub-x",
        "events": {"http://schemas.openid.net/event/backchannel-logout": {}},
        # No iat claim.
    }
    token_bytes = authlib_jwt.encode({"alg": "RS256"}, payload, private_jwk)
    token = token_bytes.decode("utf-8") if isinstance(token_bytes, bytes) else token_bytes

    # Patch oidc_issuer + client_id on a copy of settings.
    from unittest.mock import MagicMock

    mock_settings = MagicMock()
    mock_settings.oidc_issuer = ISSUER
    mock_settings.oidc_client_id = CLIENT_ID

    result = validate_logout_token(token, jwks, mock_settings)
    assert result is None


def test_validate_logout_token_future_iat(rsa_keys):
    """logout token iat too far in the future -> None."""
    from unittest.mock import MagicMock

    from waggle.integrations.oidc import validate_logout_token

    private_jwk, jwks = rsa_keys
    mock_settings = MagicMock()
    mock_settings.oidc_issuer = ISSUER
    mock_settings.oidc_client_id = CLIENT_ID

    future_iat = int(time.time()) + 400  # 400 seconds in the future.
    token = _make_logout_token(private_jwk, iat=future_iat, jti="jti-future-iat")
    result = validate_logout_token(token, jwks, mock_settings)
    assert result is None


def test_validate_logout_token_missing_jti(rsa_keys):
    """logout token missing jti -> None."""
    from unittest.mock import MagicMock

    from waggle.integrations.oidc import validate_logout_token

    private_jwk, jwks = rsa_keys
    mock_settings = MagicMock()
    mock_settings.oidc_issuer = ISSUER
    mock_settings.oidc_client_id = CLIENT_ID

    # Build token without jti.
    payload = {
        "iss": ISSUER,
        "aud": CLIENT_ID,
        "iat": int(time.time()),
        "sub": "user-sub-x",
        "events": {"http://schemas.openid.net/event/backchannel-logout": {}},
        # No jti.
    }
    token_bytes = authlib_jwt.encode({"alg": "RS256"}, payload, private_jwk)
    token = token_bytes.decode("utf-8") if isinstance(token_bytes, bytes) else token_bytes

    result = validate_logout_token(token, jwks, mock_settings)
    assert result is None


def test_validate_logout_token_neither_sub_nor_sid(rsa_keys):
    """logout token with neither sub nor sid -> None."""
    from unittest.mock import MagicMock

    from waggle.integrations.oidc import validate_logout_token

    private_jwk, jwks = rsa_keys
    mock_settings = MagicMock()
    mock_settings.oidc_issuer = ISSUER
    mock_settings.oidc_client_id = CLIENT_ID

    token = _make_logout_token(
        private_jwk,
        sub=None,
        sid=None,
        jti="jti-no-sub-no-sid",
    )
    result = validate_logout_token(token, jwks, mock_settings)
    assert result is None


@pytest.mark.parametrize(
    "kwargs",
    [
        {"iss": "https://evil.example.com/realms/x"},
        {"include_nonce": True},
        {"events": {"http://example.com/other-event": {}}},
        {"events": "not-a-dict"},
        {"iat": int(time.time()) - 200},
    ],
)
def test_validate_logout_token_enforces_its_rules_itself(rsa_keys, kwargs):
    """The pre-filter refuses these first; the real check must not lean on it."""
    from unittest.mock import MagicMock

    from waggle.integrations.oidc import validate_logout_token

    private_jwk, jwks = rsa_keys
    mock_settings = MagicMock(oidc_issuer=ISSUER, oidc_client_id=CLIENT_ID)

    token = _make_logout_token(private_jwk, jti="jti-validate-rules", **kwargs)
    assert validate_logout_token(token, jwks, mock_settings) is None


# ---------------------------------------------------------------------------
# sub path: no sessions found for user (count == 0)
# ---------------------------------------------------------------------------


async def test_backchannel_logout_sub_no_sessions_idempotent(
    app_with_session, session, rsa_keys, monkeypatch
):
    """logout_token with sub but user has no sessions -> 200 (idempotent)."""
    private_jwk, jwks = rsa_keys
    _override_oidc_settings(app_with_session, monkeypatch)

    # Create user with no OIDC sessions.
    user_no_sessions = User(
        oidc_sub="bl-no-sessions-sub",
        email="nosessions@example.com",
        terms_accepted_at=utcnow(),
        terms_version=1,
    )
    session.add(user_no_sessions)
    await session.flush()

    token = _make_logout_token(
        private_jwk,
        sub=user_no_sessions.oidc_sub,
        sid=None,
        jti="jti-sub-no-sessions-001",
    )
    with patch("waggle.api.auth.get_jwks", new_callable=AsyncMock, return_value=jwks):
        async with AsyncClient(
            transport=ASGITransport(app=app_with_session),
            base_url="http://testserver",
        ) as c:
            r = await c.post(
                "/api/auth/backchannel-logout",
                content=f"logout_token={token}",
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            )
    assert r.status_code == 200


# ---------------------------------------------------------------------------
# Audit trail: outcomes of a token the identity provider signed
# ---------------------------------------------------------------------------


async def _logout_audit_rows(session):
    from waggle.models import AuditEvent
    from waggle.models.audit_event import AuditEventType

    rows = await session.execute(
        select(AuditEvent).where(AuditEvent.event_type == AuditEventType.BACKCHANNEL_LOGOUT)
    )
    return list(rows.scalars().all())


async def _post_logout_token(app, jwks, token: str) -> int:
    with patch("waggle.api.auth.get_jwks", new_callable=AsyncMock, return_value=jwks):
        async with AsyncClient(
            transport=ASGITransport(app=app),
            base_url="http://testserver",
        ) as c:
            r = await c.post(
                "/api/auth/backchannel-logout",
                content=f"logout_token={token}",
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            )
    return r.status_code


async def test_a_processed_backchannel_logout_is_audited_with_its_user(
    app_with_session, session, rsa_keys, bl_oidc_session, bl_user, monkeypatch
):
    """The one logout an investigation cannot see from the browser's side."""
    private_jwk, jwks = rsa_keys
    _override_oidc_settings(app_with_session, monkeypatch)
    token = _make_logout_token(private_jwk, sid="keycloak-sid-abc", jti="jti-audit-sid-001")

    assert await _post_logout_token(app_with_session, jwks, token) == 200

    rows = await _logout_audit_rows(session)
    assert len(rows) == 1
    assert rows[0].user_id == bl_user.id
    assert rows[0].detail_json == {"outcome": "processed", "match": "sid", "sessions_deleted": 1}


async def test_a_backchannel_logout_that_matched_nothing_is_audited_too(
    app_with_session, session, rsa_keys, monkeypatch
):
    private_jwk, jwks = rsa_keys
    _override_oidc_settings(app_with_session, monkeypatch)
    token = _make_logout_token(private_jwk, sid="sid-nobody-has", jti="jti-audit-sid-002")

    assert await _post_logout_token(app_with_session, jwks, token) == 200

    rows = await _logout_audit_rows(session)
    assert len(rows) == 1
    assert rows[0].user_id is None
    assert rows[0].detail_json["outcome"] == "no_session"


async def test_a_refused_logout_token_is_logged_and_not_audited(
    app_with_session, session, rsa_keys, rsa_keys_wrong, monkeypatch
):
    """Unsigned by the provider means floodable, so it stays out of the table."""
    from structlog.testing import CapturingLogger

    from waggle import security_events

    _, jwks = rsa_keys
    _override_oidc_settings(app_with_session, monkeypatch)
    cap = CapturingLogger()
    monkeypatch.setattr(security_events, "log", cap)
    token = _make_logout_token(rsa_keys_wrong, jti="jti-audit-wrong-key-001")

    assert await _post_logout_token(app_with_session, jwks, token) == 400

    assert await _logout_audit_rows(session) == []
    refusals = [c.kwargs for c in cap.calls if c.args == ("backchannel_logout",)]
    assert refusals[0]["result"] == "refused"
    assert refusals[0]["reason"] == "token_invalid"


# ---------------------------------------------------------------------------
# The cheap pre-filter: junk must not reach a signature verification
# ---------------------------------------------------------------------------


async def _post_refused_without_verifying(app, token: str) -> tuple[int, str]:
    """Post a token with the verification path spied on; reaching it fails."""
    from structlog.testing import CapturingLogger

    from waggle import security_events

    cap = CapturingLogger()
    with (
        patch.object(security_events, "log", cap),
        patch(
            "waggle.api.auth.validate_logout_token",
            side_effect=AssertionError("signature verification reached"),
        ),
        patch(
            "waggle.api.auth.get_jwks",
            new_callable=AsyncMock,
            side_effect=AssertionError("JWKS fetch reached"),
        ),
    ):
        async with AsyncClient(
            transport=ASGITransport(app=app),
            base_url="http://testserver",
        ) as c:
            r = await c.post(
                "/api/auth/backchannel-logout",
                content=f"logout_token={token}",
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            )
    refusals = [c.kwargs for c in cap.calls if c.args == ("backchannel_logout",)]
    return r.status_code, refusals[0]["reason"]


@pytest.mark.parametrize(
    ("kwargs", "expected"),
    [
        ({"iss": "https://evil.example.com/realms/x"}, "prefilter_iss"),
        ({"events": {"http://example.com/other-event": {}}}, "prefilter_events"),
        ({"events": "not-a-dict"}, "prefilter_events"),
        ({"jti": ""}, "prefilter_jti"),
        ({"include_nonce": True}, "prefilter_nonce"),
        ({"iat": int(time.time()) - 200}, "prefilter_iat"),
    ],
)
async def test_an_implausible_logout_token_never_reaches_verification(
    app_with_session, rsa_keys, monkeypatch, kwargs, expected
):
    private_jwk, _ = rsa_keys
    _override_oidc_settings(app_with_session, monkeypatch)
    token = _make_logout_token(private_jwk, **kwargs)

    assert await _post_refused_without_verifying(app_with_session, token) == (400, expected)


@pytest.mark.parametrize(
    ("token", "expected"),
    [
        ("x" * 9000, "prefilter_oversized"),
        ("not-a-jwt", "prefilter_malformed"),
        ("aGVhZGVy.aGVhZGVy.sig", "prefilter_malformed"),
    ],
)
async def test_a_malformed_logout_token_never_reaches_verification(
    app_with_session, monkeypatch, token, expected
):
    _override_oidc_settings(app_with_session, monkeypatch)

    assert await _post_refused_without_verifying(app_with_session, token) == (400, expected)


async def test_a_logout_token_with_a_foreign_typ_or_alg_never_reaches_verification(
    app_with_session, rsa_keys, monkeypatch
):
    import base64
    import json

    private_jwk, _ = rsa_keys
    _override_oidc_settings(app_with_session, monkeypatch)
    header, payload, signature = _make_logout_token(private_jwk).split(".")

    def _rewritten(**changes) -> str:
        decoded = json.loads(base64.urlsafe_b64decode(header + "=" * (-len(header) % 4)))
        decoded.update(changes)
        raw = base64.urlsafe_b64encode(json.dumps(decoded).encode()).rstrip(b"=").decode()
        return f"{raw}.{payload}.{signature}"

    assert await _post_refused_without_verifying(app_with_session, _rewritten(typ="at+jwt")) == (
        400,
        "prefilter_typ",
    )
    assert await _post_refused_without_verifying(app_with_session, _rewritten(alg="none")) == (
        400,
        "prefilter_alg",
    )


async def test_a_replayed_jti_is_refused_before_verification(
    app_with_session, session, rsa_keys, monkeypatch
):
    """The replay table is a DB read, far cheaper than a signature check."""
    from waggle.models import OidcLogoutJti

    private_jwk, _ = rsa_keys
    _override_oidc_settings(app_with_session, monkeypatch)
    session.add(OidcLogoutJti(jti="jti-seen-before-001", processed_at=utcnow()))
    await session.flush()
    token = _make_logout_token(private_jwk, jti="jti-seen-before-001")

    assert await _post_refused_without_verifying(app_with_session, token) == (400, "jti_replay")


async def test_a_jti_lost_to_a_concurrent_insert_is_still_refused(
    app_with_session, session, rsa_keys, bl_oidc_session, monkeypatch
):
    """Between the early read and the write another replica may have stored it.

    Staged by blinding the early read: the insert then hits the primary key,
    which is what actually settles a race.
    """
    from waggle.models import OidcLogoutJti

    private_jwk, jwks = rsa_keys
    _override_oidc_settings(app_with_session, monkeypatch)
    session.add(OidcLogoutJti(jti="jti-race-001", processed_at=utcnow()))
    await session.flush()
    token = _make_logout_token(private_jwk, jti="jti-race-001")

    with patch(
        "waggle.api.auth.oidc_jti_service.jti_already_seen",
        new_callable=AsyncMock,
        return_value=False,
    ):
        assert await _post_logout_token(app_with_session, jwks, token) == 400


def test_the_prefilter_lets_a_genuine_token_through(rsa_keys):
    from unittest.mock import MagicMock

    from waggle.integrations.oidc import logout_token_prefilter, unverified_logout_token_jti

    private_jwk, _ = rsa_keys
    settings = MagicMock(oidc_issuer=ISSUER)
    token = _make_logout_token(private_jwk, jti="jti-prefilter-ok-001")

    assert logout_token_prefilter(token, settings) is None
    assert unverified_logout_token_jti(token) == "jti-prefilter-ok-001"
    assert unverified_logout_token_jti("not-a-jwt") is None
