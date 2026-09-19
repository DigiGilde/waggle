"""Unit tests for waggle.api.deps.

Covers:
- require_session: missing/invalid/expired cookie cases.
- require_user: legacy path locked when synthetic-auth=False; missing user_id;
  user lookup miss; synthetic dev-user missing -> 500.
- require_terms_accepted: blocks unaccepted users.
- get_mm_client_for_card: 404 when no/expired account, 500 when base_url missing.
- _ip_hash: hashes IP+secret deterministically and uses 'unknown' when client missing.
"""

from __future__ import annotations

import uuid
from unittest.mock import MagicMock

import pytest
from fastapi import HTTPException
from sqlalchemy import select
from starlette.requests import Request

from waggle.api.deps import (
    _ip_hash,
    build_mm_client,
    db_session,
    get_mm_client_for_card,
    require_session,
    require_terms_accepted,
    require_user,
    settings_dep,
)
from waggle.auth import sign_session
from waggle.config import get_settings
from waggle.models import ConnectedAccount, User

# ---------------------------------------------------------------------------
# require_session
# ---------------------------------------------------------------------------


def _request(cookie: str | None) -> Request:
    headers = [(b"cookie", f"waggle_session={cookie}".encode())] if cookie else []
    return Request({"type": "http", "headers": headers})


def test_require_session_raises_when_no_cookie() -> None:
    settings = get_settings()
    with pytest.raises(HTTPException) as exc:
        require_session(_request(None), settings=settings)
    assert exc.value.status_code == 401
    assert "not authenticated" in exc.value.detail.lower()


def test_require_session_rejects_garbage() -> None:
    settings = get_settings()
    with pytest.raises(HTTPException) as exc:
        require_session(_request("not.a.real.cookie"), settings=settings)
    assert exc.value.status_code == 401


def test_require_session_rejects_expired(monkeypatch) -> None:
    """A valid cookie that is older than max_age is reported as 'session expired'."""
    from pydantic import SecretStr

    settings = get_settings()
    cookie = sign_session(settings.secret_key.get_secret_value(), {"user_id": str(uuid.uuid4())})

    s = MagicMock()
    s.secret_key = settings.secret_key
    # Explicitly set to empty SecretStr so the MagicMock auto-attribute does
    # not trigger the MultiFernet path in verify helpers.
    s.secret_key_legacy = SecretStr("")
    s.cookie_max_age = -1  # already expired
    s.cookie_name = "waggle_session"

    with pytest.raises(HTTPException) as exc:
        require_session(_request(cookie), settings=s)
    assert exc.value.status_code == 401
    assert "expired" in exc.value.detail.lower()


def test_require_session_returns_payload_on_valid_cookie() -> None:
    settings = get_settings()
    cookie = sign_session(settings.secret_key.get_secret_value(), {"user_id": "u-1"})
    payload = require_session(_request(cookie), settings=settings)
    assert payload == {"user_id": "u-1"}


# ---------------------------------------------------------------------------
# require_user
# ---------------------------------------------------------------------------


async def test_require_user_legacy_locked_when_synthetic_off(session, monkeypatch) -> None:
    monkeypatch.setenv("WAGGLE_DEV_SYNTHETIC_AUTH", "0")
    get_settings.cache_clear()
    try:
        s = get_settings()
        with pytest.raises(HTTPException) as exc:
            await require_user(session=session, _session_payload={"sub": "waggle-user"}, settings=s)
        assert exc.value.status_code == 401
        assert "legacy" in exc.value.detail.lower()
    finally:
        monkeypatch.setenv("WAGGLE_DEV_SYNTHETIC_AUTH", "1")
        get_settings.cache_clear()


async def test_require_user_legacy_500_when_synthetic_user_missing(session) -> None:
    """When synthetic-auth is on but the dev User row is missing, raise 500."""
    s = get_settings()
    # Ensure no synthetic user exists.
    from waggle.config import DEV_SYNTHETIC_OIDC_SUB

    existing = (
        await session.execute(select(User).where(User.oidc_sub == DEV_SYNTHETIC_OIDC_SUB))
    ).scalar_one_or_none()
    if existing is not None:
        await session.delete(existing)
        await session.flush()

    with pytest.raises(HTTPException) as exc:
        await require_user(session=session, _session_payload={"sub": "waggle-user"}, settings=s)
    assert exc.value.status_code == 500


async def test_require_user_returns_synthetic_when_present(session, user_id) -> None:
    s = get_settings()
    # user_id fixture creates the synthetic dev-user.
    user = await require_user(session=session, _session_payload={"sub": "waggle-user"}, settings=s)
    assert user.id == user_id


async def test_require_user_rejects_payload_without_user_id(session) -> None:
    s = get_settings()
    with pytest.raises(HTTPException) as exc:
        await require_user(session=session, _session_payload={}, settings=s)
    assert exc.value.status_code == 401


async def test_require_user_returns_401_when_user_lookup_misses(session) -> None:
    s = get_settings()
    with pytest.raises(HTTPException) as exc:
        await require_user(session=session, _session_payload={"user_id": "ghost-id"}, settings=s)
    assert exc.value.status_code == 401


async def test_require_user_returns_real_user(session) -> None:
    from datetime import UTC, datetime, timedelta

    from waggle.crypto import encrypt_oidc_token
    from waggle.models import OidcSession

    user = User(oidc_sub="kc-r", email="r@example.com")
    session.add(user)
    await session.flush()

    s = get_settings()
    secret_key = s.secret_key.get_secret_value()
    oidc_session = OidcSession(
        user_id=user.id,
        refresh_token_encrypted=encrypt_oidc_token("rt", secret_key),
        access_token_encrypted=encrypt_oidc_token("at", secret_key),
        id_token_encrypted=encrypt_oidc_token("it", secret_key),
        expires_at=datetime.now(UTC) + timedelta(hours=1),
    )
    session.add(oidc_session)
    await session.flush()

    found = await require_user(
        session=session,
        _session_payload={"user_id": str(user.id), "oidc_session_id": str(oidc_session.id)},
        settings=s,
    )
    assert found.id == user.id


async def test_require_user_rejects_a_payload_without_an_oidc_session_id(session) -> None:
    """A legacy cookie carrying only a user_id is not a session."""
    with pytest.raises(HTTPException) as exc:
        await require_user(
            session=session,
            _session_payload={"user_id": str(uuid.uuid4())},
            settings=get_settings(),
        )
    assert exc.value.status_code == 401
    assert exc.value.detail == "invalid session payload"


# ---------------------------------------------------------------------------
# require_terms_accepted
# ---------------------------------------------------------------------------


async def test_require_terms_accepted_blocks_when_no_terms() -> None:
    from waggle.api.problems import Problem

    user = User(oidc_sub="x", email="y@x.com", terms_accepted_at=None)
    with pytest.raises(Problem) as exc:
        await require_terms_accepted(user=user)
    assert exc.value.status_code == 403


async def test_require_terms_accepted_passes_when_accepted() -> None:
    from waggle.models.base import utcnow

    user = User(oidc_sub="x", email="y@x.com", terms_accepted_at=utcnow(), terms_version=1)
    result = await require_terms_accepted(user=user)
    assert result is user


# ---------------------------------------------------------------------------
# get_mm_client_for_card / build_mm_client
# ---------------------------------------------------------------------------


async def test_get_mm_client_404_when_account_id_none(session) -> None:
    user = User(oidc_sub="kc-mm-none", email="m1@example.com")
    session.add(user)
    await session.flush()

    s = get_settings()
    with pytest.raises(HTTPException) as exc:
        await get_mm_client_for_card(session, s, user.id, None)
    assert exc.value.status_code == 404


async def test_get_mm_client_404_when_account_missing(session) -> None:
    user = User(oidc_sub="kc-mm-miss", email="m1b@example.com")
    session.add(user)
    await session.flush()

    s = get_settings()
    with pytest.raises(HTTPException) as exc:
        await get_mm_client_for_card(session, s, user.id, uuid.uuid4())
    assert exc.value.status_code == 404


async def test_get_mm_client_404_when_account_status_not_ok(session) -> None:
    user = User(oidc_sub="kc-mm-bad", email="m2@example.com")
    session.add(user)
    await session.flush()
    bad = ConnectedAccount(
        user_id=user.id,
        provider="mattermost",
        base_url="https://chat.example.com",
        token_encrypted=b"\x00" * 16,
        meta={},
        status="error",
    )
    session.add(bad)
    await session.flush()

    s = get_settings()
    with pytest.raises(HTTPException) as exc:
        await get_mm_client_for_card(session, s, user.id, bad.id)
    assert exc.value.status_code == 404


async def test_build_mm_client_500_when_base_url_empty(session) -> None:
    from waggle.crypto import encrypt_token

    user = User(oidc_sub="kc-mm-nb", email="m3@example.com")
    session.add(user)
    await session.flush()

    s = get_settings()
    secret = s.secret_key.get_secret_value()
    acct = ConnectedAccount(
        user_id=user.id,
        provider="mattermost",
        base_url="",  # empty -> build_mm_client raises 500
        token_encrypted=encrypt_token("token-x", secret),
        meta={},
        status="ok",
    )
    session.add(acct)
    await session.flush()

    with pytest.raises(HTTPException) as exc:
        build_mm_client(acct, s)
    assert exc.value.status_code == 500


async def test_get_mm_client_returns_client_on_happy_path(session) -> None:
    from waggle.crypto import encrypt_token

    user = User(oidc_sub="kc-mm-ok", email="m4@example.com")
    session.add(user)
    await session.flush()

    s = get_settings()
    secret = s.secret_key.get_secret_value()
    acct = ConnectedAccount(
        user_id=user.id,
        provider="mattermost",
        base_url="https://chat.example.com",
        token_encrypted=encrypt_token("plaintext-mm-token", secret),
        meta={},
        status="ok",
    )
    session.add(acct)
    await session.flush()

    client = await get_mm_client_for_card(session, get_settings(), user.id, acct.id)
    # The stored value is the clean root; the client talks to <root>/api/v4.
    assert client.base_url == "https://chat.example.com/api/v4"


async def test_get_mm_client_returns_dev_mock_when_installed(session, dev_mm_mock) -> None:
    """With the dev mock installed, a valid account resolves to it instead of
    a real client - the preview path, absent by default and in tests."""
    from devtools.mattermost_dev import DevMockMattermostClient
    from waggle.crypto import encrypt_token

    user = User(oidc_sub="kc-mm-mock", email="m5@example.com")
    session.add(user)
    await session.flush()

    secret = get_settings().secret_key.get_secret_value()
    acct = ConnectedAccount(
        user_id=user.id,
        provider="mattermost",
        base_url="https://chat.example.com",
        token_encrypted=encrypt_token("plaintext-mm-token", secret),
        meta={},
        status="ok",
    )
    session.add(acct)
    await session.flush()

    client = await get_mm_client_for_card(session, get_settings(), user.id, acct.id)
    assert isinstance(client, DevMockMattermostClient)


async def test_saved_root_id_reaches_the_dev_mock_and_is_inert_for_a_real_client(
    session, dev_mm_mock
) -> None:
    """The card's thread root is handed to the mock; without the mock installed
    the same argument changes nothing. The body is not passed at all: a
    refs-only card has none, and the mock derives it."""
    from devtools.mattermost_dev import DevMockMattermostClient
    from waggle.crypto import encrypt_token
    from waggle.integrations import set_client_factory

    user = User(oidc_sub="kc-mm-saved", email="m5b@example.com")
    session.add(user)
    await session.flush()

    real = get_settings()
    secret = real.secret_key.get_secret_value()
    acct = ConnectedAccount(
        user_id=user.id,
        provider="mattermost",
        base_url="https://chat.example.com",
        token_encrypted=encrypt_token("plaintext-mm-token", secret),
        meta={},
        status="ok",
    )
    session.add(acct)
    await session.flush()

    client = await get_mm_client_for_card(
        session, real, user.id, acct.id, saved_root_id="somerootidxxxxxxxxxxxxxxxx"
    )
    assert isinstance(client, DevMockMattermostClient)
    assert (await client.get_post("p-saved"))["message"]

    # Uninstalled, the same call builds from the account's own token. The
    # settings object is not consulted either way: the factory decides.
    set_client_factory(None)
    plain = await get_mm_client_for_card(
        session, real, user.id, acct.id, saved_root_id="somerootidxxxxxxxxxxxxxxxx"
    )
    assert not isinstance(plain, DevMockMattermostClient)
    assert plain.base_url == "https://chat.example.com/api/v4"


async def test_build_mm_client_500_when_base_url_unsafe_ssrf(session) -> None:
    """A base_url that fails SSRF validation -> 500 without leaking the URL.

    Legacy rows from older Waggle releases can hold a base_url that bypassed
    the PUT-time schema gate, so this branch stays reachable.
    """
    from waggle.crypto import encrypt_token

    user = User(oidc_sub="kc-mm-ssrf", email="m6@example.com")
    session.add(user)
    await session.flush()

    s = get_settings()
    secret = s.secret_key.get_secret_value()
    acct = ConnectedAccount(
        user_id=user.id,
        provider="mattermost",
        base_url="http://127.0.0.1",
        token_encrypted=encrypt_token("token-x", secret),
        meta={},
        status="ok",
    )
    session.add(acct)
    await session.flush()

    with pytest.raises(HTTPException) as exc:
        build_mm_client(acct, s)
    assert exc.value.status_code == 500
    assert exc.value.detail == "base_url invalid"
    assert "127.0.0.1" not in str(exc.value.detail)


# ---------------------------------------------------------------------------
# _ip_hash
# ---------------------------------------------------------------------------


def test_ip_hash_returns_short_hex_with_secret() -> None:
    request = MagicMock()
    request.client.host = "1.2.3.4"
    digest = _ip_hash(request, "the-secret")
    assert len(digest) == 32
    int(digest, 16)  # parses as hex


def test_ip_hash_is_deterministic_for_same_inputs() -> None:
    request = MagicMock()
    request.client.host = "1.2.3.4"
    a = _ip_hash(request, "secret-A")
    b = _ip_hash(request, "secret-A")
    assert a == b


def test_ip_hash_changes_with_secret() -> None:
    request = MagicMock()
    request.client.host = "1.2.3.4"
    a = _ip_hash(request, "secret-A")
    b = _ip_hash(request, "secret-B")
    assert a != b


def test_ip_hash_uses_unknown_when_client_missing() -> None:
    request = MagicMock()
    request.client = None
    digest = _ip_hash(request, "the-secret")
    assert len(digest) == 32


# ---------------------------------------------------------------------------
# settings_dep / db_session helpers
# ---------------------------------------------------------------------------


def test_settings_dep_returns_singleton() -> None:
    a = settings_dep()
    b = settings_dep()
    assert a is b


async def test_db_session_yields_async_session() -> None:
    """The db_session generator yields an AsyncSession instance."""
    from sqlalchemy.ext.asyncio import AsyncSession

    from waggle.db import reset_engine_for_tests

    reset_engine_for_tests()
    gen = db_session()
    s = await anext(gen)
    assert isinstance(s, AsyncSession)
    # Cleanup the generator.
    await s.close()
    try:
        await anext(gen)
    except (StopAsyncIteration, RuntimeError):
        pass
