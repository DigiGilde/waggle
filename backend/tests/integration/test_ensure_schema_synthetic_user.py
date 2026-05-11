"""Integration test: _ensure_schema creates synthetic dev-user idempotently."""

import pytest
from sqlalchemy import select

from waggle.config import DEV_SYNTHETIC_OIDC_SUB
from waggle.models import User
from waggle.sync_runner import _ensure_schema


@pytest.mark.asyncio
async def test_ensure_schema_creates_synthetic_user(session) -> None:
    # _ensure_schema uses session_scope() internally, which reuses the
    # in-memory engine set up by the session fixture. The session fixture
    # already called create_all, so we just call _ensure_schema to trigger
    # the synthetic-user bootstrap.
    await _ensure_schema()

    result = (
        await session.execute(select(User).where(User.oidc_sub == DEV_SYNTHETIC_OIDC_SUB))
    ).scalar_one_or_none()
    assert result is not None
    assert result.oidc_sub == DEV_SYNTHETIC_OIDC_SUB
    assert result.terms_accepted_at is not None


@pytest.mark.asyncio
async def test_ensure_schema_is_idempotent(session) -> None:
    # Call twice - should not raise and should result in exactly one user.
    await _ensure_schema()
    await _ensure_schema()

    results = (
        (await session.execute(select(User).where(User.oidc_sub == DEV_SYNTHETIC_OIDC_SUB)))
        .scalars()
        .all()
    )
    assert len(results) == 1
