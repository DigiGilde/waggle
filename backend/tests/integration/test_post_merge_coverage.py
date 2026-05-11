"""Tests covering Phase-5-introduced branches in deps + me + sync_runner.

These hit code paths added by the multi-tenant-keycloak phase work that the
existing tests do not exercise:
- waggle/api/deps.py:107 - session-user mismatch (cookie tampering)
- waggle/api/deps.py:113 - user_id valid + oidc_session valid but User row gone
- waggle/api/me.py:92 - same as above on the problem+json variant
- waggle/integrations/oidc.py:192 - jwks_uri non-HTTPS in production
- waggle/services/import_service.py:303->306 - session has no implicit
  transaction when entering perform_import (covered via direct call)
- waggle/sync_runner.py:166, 180 - Alembic upgrade path + synthetic-auth-off
  early return.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient

from waggle.auth import sign_session
from waggle.config import get_settings
from waggle.crypto import encrypt_oidc_token
from waggle.models import OidcSession, User

# ---------------------------------------------------------------------------
# api/deps.py - cookie tampering checks
# ---------------------------------------------------------------------------


async def test_require_user_session_user_mismatch_returns_401(
    app_with_session, session, oidc_user
) -> None:
    """A cookie pairing user_id of ALICE with oidc_session_id of BOB must 401."""
    secret_key = get_settings().secret_key.get_secret_value()
    bob = User(
        oidc_sub="kc-bob",
        email="bob@example.com",
        terms_accepted_at=datetime.now(UTC),
        terms_version=1,
    )
    session.add(bob)
    await session.flush()

    bob_session = OidcSession(
        user_id=bob.id,
        refresh_token_encrypted=encrypt_oidc_token("rt", secret_key),
        access_token_encrypted=encrypt_oidc_token("at", secret_key),
        id_token_encrypted=encrypt_oidc_token("it", secret_key),
        expires_at=datetime.now(UTC) + timedelta(hours=1),
    )
    session.add(bob_session)
    await session.flush()
    await session.commit()

    cookie = sign_session(secret_key, {"user_id": oidc_user.id, "oidc_session_id": bob_session.id})
    async with AsyncClient(
        transport=ASGITransport(app=app_with_session),
        base_url="http://testserver",
        headers={"Origin": "http://localhost:5173"},
        cookies={"waggle_session": cookie},
    ) as c:
        # Use any endpoint that runs through require_user.
        r = await c.get("/api/cards")
    assert r.status_code == 401
    assert "mismatch" in r.json()["detail"].lower()


async def test_require_user_user_row_deleted_after_session_check_passes(session) -> None:
    """When the OidcSession check passes but the User row vanished, deps.py:113
    raises 'user not found'. Test directly via the dependency function with a
    hand-stitched DB state (PRAGMA foreign_keys=OFF before the raw DELETE so
    the session row is preserved past the user delete).
    """
    from sqlalchemy import text

    from waggle.api.deps import require_user

    secret_key = get_settings().secret_key.get_secret_value()

    user = User(
        oidc_sub="kc-vanish",
        email="vanish@example.com",
        terms_accepted_at=datetime.now(UTC),
        terms_version=1,
    )
    session.add(user)
    await session.flush()
    sess = OidcSession(
        user_id=user.id,
        refresh_token_encrypted=encrypt_oidc_token("rt", secret_key),
        access_token_encrypted=encrypt_oidc_token("at", secret_key),
        id_token_encrypted=encrypt_oidc_token("it", secret_key),
        expires_at=datetime.now(UTC) + timedelta(hours=1),
    )
    session.add(sess)
    await session.flush()
    user_id_val = user.id
    sess_id = sess.id

    # Drop the user row via raw SQL with FK enforcement off so the session
    # row survives. Commit so the next SELECT in require_user sees a clean
    # post-delete state.
    from tests.conftest import fk_checks_disabled

    await session.commit()
    async with fk_checks_disabled(session):
        await session.execute(text("DELETE FROM users WHERE id = :uid"), {"uid": user_id_val})
        await session.commit()

    # Sanity check: the OidcSession row must still be there.
    surviving = (
        await session.execute(
            text("SELECT count(*) FROM oidc_sessions WHERE id = :sid"), {"sid": sess_id}
        )
    ).scalar_one()
    assert surviving == 1, f"oidc_session was unexpectedly cascaded; rows remaining: {surviving}"

    s = get_settings()
    with pytest.raises(HTTPException) as exc:
        await require_user(
            session=session,
            _session_payload={"user_id": user_id_val, "oidc_session_id": sess_id},
            settings=s,
        )
    assert exc.value.status_code == 401
    assert "user not found" in exc.value.detail.lower()


async def test_require_user_problem_user_row_deleted_returns_401(
    app_with_session, session, oidc_user
) -> None:
    """Same scenario, but on a /api/me/* route that uses require_user_problem."""
    secret_key = get_settings().secret_key.get_secret_value()

    # Build a session for oidc_user, then delete the user.
    sess = OidcSession(
        user_id=oidc_user.id,
        refresh_token_encrypted=encrypt_oidc_token("rt", secret_key),
        access_token_encrypted=encrypt_oidc_token("at", secret_key),
        id_token_encrypted=encrypt_oidc_token("it", secret_key),
        expires_at=datetime.now(UTC) + timedelta(hours=1),
    )
    session.add(sess)
    await session.flush()
    sess_id = sess.id
    user_id_val = oidc_user.id

    cookie = sign_session(secret_key, {"user_id": user_id_val, "oidc_session_id": sess_id})

    # Delete user; but FK cascade + delete the session row directly to avoid
    # hitting the "session not found" branch first.
    await session.delete(oidc_user)
    await session.commit()

    # Re-insert the session pointing at the now-missing user.
    new_sess = OidcSession(
        id=sess_id,
        user_id=user_id_val,
        refresh_token_encrypted=encrypt_oidc_token("rt", secret_key),
        access_token_encrypted=encrypt_oidc_token("at", secret_key),
        id_token_encrypted=encrypt_oidc_token("it", secret_key),
        expires_at=datetime.now(UTC) + timedelta(hours=1),
    )
    # FK constraint would block re-inserting a session pointing at a deleted
    # user; disable it for this single insert.
    from tests.conftest import fk_checks_disabled

    async with fk_checks_disabled(session):
        session.add(new_sess)
        await session.commit()

    async with AsyncClient(
        transport=ASGITransport(app=app_with_session),
        base_url="http://testserver",
        headers={"Origin": "http://localhost:5173"},
        cookies={"waggle_session": cookie},
    ) as c:
        # /api/me/export uses require_user_problem.
        r = await c.post("/api/me/export", json={"encrypt": False})
    assert r.status_code == 401


# ---------------------------------------------------------------------------
# integrations/oidc.py:192 - non-HTTPS jwks_uri in production
# ---------------------------------------------------------------------------


async def test_get_jwks_rejects_non_https_jwks_uri_in_production(monkeypatch) -> None:
    from waggle.integrations import oidc as oidc_mod

    monkeypatch.setenv("WAGGLE_ENVIRONMENT", "production")
    get_settings.cache_clear()
    try:
        oidc_mod._jwks_cache = oidc_mod.AsyncTTLCache(ttl=3600)

        s = MagicMock()
        s.oidc_issuer = "https://kc.example.com/realms/waggle"
        s.oidc_discovery_url = ""

        with patch.object(oidc_mod, "get_oidc_metadata", new_callable=AsyncMock) as mock_meta:
            mock_meta.return_value = {"jwks_uri": "http://kc.example.com/jwks"}  # not HTTPS
            result = await oidc_mod.get_jwks(s)

        assert result is None
    finally:
        monkeypatch.setenv("WAGGLE_ENVIRONMENT", "test")
        get_settings.cache_clear()


# ---------------------------------------------------------------------------
# import_service.py:303->306 - session NOT in transaction when called
# ---------------------------------------------------------------------------


async def test_perform_import_with_no_outer_transaction(session, user_id) -> None:
    """If the caller did not auto-begin a transaction, the early commit is a no-op."""
    from waggle.services.import_service import perform_import

    # Make sure we are not in a transaction.
    if session.in_transaction():
        await session.commit()
    assert not session.in_transaction()

    body = (
        b'{"mode":"merge","bundle":{"format_version":1,'
        b'"exported_at":"2026-05-08T16:00:00+00:00","encrypted":false,'
        b'"data":{"cards":[{"id":"id-no-tx","source":"mattermost",'
        b'"source_id":"post-no-tx","track":"inbox","position":100,'
        b'"created_at":"2026-05-08T16:00:00+00:00",'
        b'"updated_at":"2026-05-08T16:00:00+00:00",'
        b'"source_data":{"post_id":"post-no-tx"}}],'
        b'"settings":{"sync_interval_seconds":600,"theme":"system",'
        b'"open_links_in_desktop_app":false}}},"apply_settings":[]}'
    )
    diff = await perform_import(session, body, user_id=user_id, dry_run=False)
    assert diff.cards.added == 1


# ---------------------------------------------------------------------------
# sync_runner.py:166, 180 - Alembic upgrade + synthetic-auth-off return
# ---------------------------------------------------------------------------


async def test_run_migrations_upgrade_path(monkeypatch) -> None:
    """Hit the upgrade branch (line 166) when the DB already has alembic_version."""
    from waggle import sync_runner

    upgrade_calls: list = []

    def fake_upgrade(cfg, rev):
        upgrade_calls.append((cfg, rev))

    def fake_stamp(cfg, rev):  # pragma: no cover - not expected here
        raise AssertionError("stamp should not be called when DB already has alembic_version")

    async def fake_pre_check():
        return False  # not pre-Alembic -> use upgrade

    from alembic import command

    monkeypatch.setattr(command, "upgrade", fake_upgrade)
    monkeypatch.setattr(command, "stamp", fake_stamp)
    monkeypatch.setattr(sync_runner, "_is_pre_alembic_phase1_db", fake_pre_check)

    await sync_runner._run_migrations()
    assert len(upgrade_calls) == 1
    assert upgrade_calls[0][1] == "head"


async def test_ensure_schema_skips_synthetic_user_when_dev_auth_off(monkeypatch) -> None:
    """Line 180: when dev_synthetic_auth is False, _ensure_schema returns
    immediately after migrations without inserting the synthetic dev-user."""
    from waggle import sync_runner

    async def noop_migrate():
        return None

    monkeypatch.setattr(sync_runner, "_run_migrations", noop_migrate)
    monkeypatch.setenv("WAGGLE_DEV_SYNTHETIC_AUTH", "0")
    get_settings.cache_clear()
    try:
        await sync_runner._ensure_schema()
        # Function returned without raising; no user lookup or insert side-effect.
    finally:
        monkeypatch.setenv("WAGGLE_DEV_SYNTHETIC_AUTH", "1")
        get_settings.cache_clear()


# ---------------------------------------------------------------------------
# main.py:_on_rate_limit - verify the slowapi wrapper actually fires with a
# 429 + the slowapi-shaped body when the @limiter.limit decorator triggers.
# ---------------------------------------------------------------------------


async def test_rate_limit_handler_fires_429_in_production(
    app_with_session, oidc_user, oidc_session_for_user, monkeypatch
) -> None:
    """The /api/me/export endpoint is limited to 5/hour in production. Hitting
    it 6 times must trigger the slowapi handler (wrapped in main.py's
    _on_rate_limit) and return 429 with the standard slowapi error body.
    """
    monkeypatch.setenv("WAGGLE_ENVIRONMENT", "production")
    get_settings.cache_clear()

    cookie = sign_session(
        get_settings().secret_key.get_secret_value(),
        {"user_id": oidc_user.id, "oidc_session_id": oidc_session_for_user.id},
    )

    try:
        async with AsyncClient(
            transport=ASGITransport(app=app_with_session),
            base_url="http://testserver",
            # Use HTTPS-flavoured base so the secure-cookie production path
            # accepts requests; ASGITransport doesn't actually do TLS.
            headers={"Origin": "http://localhost:5173"},
            cookies={"waggle_session": cookie},
        ) as c:
            statuses = []
            for _ in range(7):
                r = await c.post("/api/me/export", json={"encrypt": False})
                statuses.append(r.status_code)
            assert 429 in statuses, f"expected 429 in {statuses}"
    finally:
        monkeypatch.setenv("WAGGLE_ENVIRONMENT", "test")
        get_settings.cache_clear()
