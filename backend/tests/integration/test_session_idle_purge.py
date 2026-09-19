"""An abandoned login must not keep its encrypted Keycloak tokens at rest.

The session cookie dies after cookie_max_age of silence, but the OidcSession
row behind it stayed forever, refresh/access/id tokens included.
"""

from __future__ import annotations

import asyncio
from datetime import timedelta

import pytest
from sqlalchemy import select, text

from tests.conftest import test_schema_name as schema_name
from waggle.config import get_settings
from waggle.crypto import encrypt_oidc_token
from waggle.models import OidcSession
from waggle.models.base import utcnow


def _row(user_id, *, created_days: int, last_seen_days: int | None) -> OidcSession:
    secret = get_settings().secret_key.get_secret_value()
    return OidcSession(
        user_id=user_id,
        refresh_token_encrypted=encrypt_oidc_token("r", secret),
        access_token_encrypted=encrypt_oidc_token("a", secret),
        id_token_encrypted=encrypt_oidc_token("i", secret),
        expires_at=utcnow() + timedelta(hours=1),
        created_at=utcnow() - timedelta(days=created_days),
        last_seen_at=(
            None if last_seen_days is None else utcnow() - timedelta(days=last_seen_days)
        ),
    )


async def test_purge_deletes_only_the_idle_sessions(session, oidc_user) -> None:
    from waggle.services.auth_service import purge_idle_oidc_sessions

    active = _row(oidc_user.id, created_days=90, last_seen_days=1)
    idle = _row(oidc_user.id, created_days=90, last_seen_days=10)
    session.add_all([active, idle])
    await session.commit()

    deleted = await purge_idle_oidc_sessions(session)
    await session.commit()
    assert deleted == 1
    remaining = (await session.execute(select(OidcSession.id))).scalars().all()
    assert active.id in remaining
    assert idle.id not in remaining


async def test_an_active_session_is_never_purged(session, oidc_user) -> None:
    """Age since login is not a reason to delete: only silence is."""
    from waggle.services.auth_service import purge_idle_oidc_sessions

    active = _row(oidc_user.id, created_days=365, last_seen_days=0)
    session.add(active)
    await session.commit()

    assert await purge_idle_oidc_sessions(session) == 0
    remaining = (await session.execute(select(OidcSession.id))).scalars().all()
    assert active.id in remaining


async def test_a_session_never_touched_after_login_falls_back_to_created_at(
    session, oidc_user
) -> None:
    """last_seen_at is NULL until the middleware stamps it, which a login
    abandoned on the spot never reaches."""
    from waggle.services.auth_service import purge_idle_oidc_sessions

    young = _row(oidc_user.id, created_days=1, last_seen_days=None)
    old = _row(oidc_user.id, created_days=10, last_seen_days=None)
    session.add_all([young, old])
    await session.commit()

    assert await purge_idle_oidc_sessions(session) == 1
    remaining = (await session.execute(select(OidcSession.id))).scalars().all()
    assert young.id in remaining
    assert old.id not in remaining


async def test_run_session_purge_once(session, oidc_user) -> None:
    """The one-shot helper opens its own session-scope, like the jti purge."""
    from waggle.config import get_settings as _get_settings
    from waggle.db import reset_engine_for_tests
    from waggle.services import cleanup_runner

    session.add(_row(oidc_user.id, created_days=30, last_seen_days=30))
    await session.commit()

    deleted = await cleanup_runner.run_session_purge_once()
    assert deleted >= 1

    _get_settings.cache_clear()
    reset_engine_for_tests()


async def test_session_purge_loop_runs_and_cancels(monkeypatch, tmp_path) -> None:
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

    calls = {"n": 0}
    real_purge = cleanup_runner.purge_idle_oidc_sessions

    async def counting_purge(s):
        calls["n"] += 1
        return await real_purge(s)

    monkeypatch.setattr(cleanup_runner, "purge_idle_oidc_sessions", counting_purge)
    monkeypatch.setattr(cleanup_runner, "SESSION_PURGE_INTERVAL_SECONDS", 0)

    task = asyncio.create_task(cleanup_runner.session_purge_loop())
    for _ in range(200):
        await asyncio.sleep(0.005)
        if calls["n"] >= 2:
            break
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert calls["n"] >= 2

    async with engine.begin() as conn:
        await conn.execute(text(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE'))
    await engine.dispose()
    reset_engine_for_tests()
    get_settings.cache_clear()


async def test_session_purge_loop_swallows_errors(monkeypatch, tmp_path) -> None:
    from waggle.db import reset_engine_for_tests
    from waggle.services import cleanup_runner

    monkeypatch.setenv("WAGGLE_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("WAGGLE_ALLOWED_ORIGINS", "http://localhost:5173")
    get_settings.cache_clear()
    reset_engine_for_tests()

    calls = {"n": 0}

    async def boom(s):
        calls["n"] += 1
        raise RuntimeError("purge boom")

    monkeypatch.setattr(cleanup_runner, "purge_idle_oidc_sessions", boom)
    monkeypatch.setattr(cleanup_runner, "SESSION_PURGE_INTERVAL_SECONDS", 0)

    task = asyncio.create_task(cleanup_runner.session_purge_loop())
    for _ in range(200):
        await asyncio.sleep(0.005)
        if calls["n"] >= 2:
            break
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert calls["n"] >= 2

    reset_engine_for_tests()
    get_settings.cache_clear()
