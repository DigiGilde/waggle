"""Integration test: _ensure_schema creates synthetic dev-user idempotently."""

import pytest
from sqlalchemy import select

from waggle import sync_runner
from waggle.config import DEV_SYNTHETIC_OIDC_SUB
from waggle.models import User
from waggle.sync_runner import _ensure_schema


async def _noop_migrate() -> None:
    # The session fixture already built the schema via create_all, so the real
    # `upgrade head` would collide with the existing tables. These tests only
    # exercise the synthetic-user bootstrap, so stub the migration step out.
    return None


@pytest.mark.asyncio
async def test_ensure_schema_creates_synthetic_user(session, monkeypatch) -> None:
    monkeypatch.setattr(sync_runner, "_run_migrations", _noop_migrate)
    await _ensure_schema()

    result = (
        await session.execute(select(User).where(User.oidc_sub == DEV_SYNTHETIC_OIDC_SUB))
    ).scalar_one_or_none()
    assert result is not None
    assert result.oidc_sub == DEV_SYNTHETIC_OIDC_SUB
    assert result.terms_accepted_at is not None


@pytest.mark.asyncio
async def test_ensure_schema_is_idempotent(session, monkeypatch) -> None:
    monkeypatch.setattr(sync_runner, "_run_migrations", _noop_migrate)
    # Call twice - should not raise and should result in exactly one user.
    await _ensure_schema()
    await _ensure_schema()

    results = (
        (await session.execute(select(User).where(User.oidc_sub == DEV_SYNTHETIC_OIDC_SUB)))
        .scalars()
        .all()
    )
    assert len(results) == 1
