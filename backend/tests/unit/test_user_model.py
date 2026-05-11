"""Tests for User model."""

import pytest
from sqlalchemy.exc import IntegrityError

from waggle.config import DEV_SYNTHETIC_EMAIL, DEV_SYNTHETIC_OIDC_SUB
from waggle.models import User


async def test_user_can_be_created(session) -> None:
    user = User(oidc_sub="sub-abc", email="alice@example.com")
    session.add(user)
    await session.flush()
    assert user.id is not None
    assert user.oidc_sub == "sub-abc"
    assert user.email == "alice@example.com"


async def test_user_oidc_sub_is_unique(session) -> None:
    u1 = User(oidc_sub="same-sub", email="first@example.com")
    u2 = User(oidc_sub="same-sub", email="second@example.com")
    session.add(u1)
    await session.flush()
    session.add(u2)
    with pytest.raises(IntegrityError):
        await session.flush()


async def test_user_terms_acceptance_optional(session) -> None:
    user = User(oidc_sub="no-terms-sub", email="anon@example.com", terms_accepted_at=None)
    session.add(user)
    await session.flush()
    await session.refresh(user)
    assert user.terms_accepted_at is None
    assert user.terms_version is None


def test_dev_synthetic_constants() -> None:
    assert DEV_SYNTHETIC_OIDC_SUB == "dev-synthetic"
    assert DEV_SYNTHETIC_EMAIL == "dev@waggle.local"
