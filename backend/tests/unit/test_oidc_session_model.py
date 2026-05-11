"""Tests for OidcSession model."""

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy.exc import IntegrityError

from waggle.models import OidcSession, User


def _future() -> datetime:
    return datetime.now(UTC) + timedelta(hours=1)


async def test_oidc_session_can_be_created(session) -> None:
    user = User(oidc_sub="sub-session-test", email="bob@example.com")
    session.add(user)
    await session.flush()

    oidc = OidcSession(
        user_id=user.id,
        refresh_token_encrypted=b"enc-refresh",
        access_token_encrypted=b"enc-access",
        id_token_encrypted=b"enc-id",
        expires_at=_future(),
    )
    session.add(oidc)
    await session.flush()
    assert oidc.id is not None
    assert oidc.user_id == user.id


async def test_oidc_session_cascade_delete(session) -> None:
    from sqlalchemy import select

    user = User(oidc_sub="sub-cascade", email="carol@example.com")
    session.add(user)
    await session.flush()

    oidc = OidcSession(
        user_id=user.id,
        refresh_token_encrypted=b"r",
        access_token_encrypted=b"a",
        id_token_encrypted=b"i",
        expires_at=_future(),
    )
    session.add(oidc)
    await session.flush()
    oidc_id = oidc.id

    await session.delete(user)
    await session.flush()

    result = (
        await session.execute(select(OidcSession).where(OidcSession.id == oidc_id))
    ).scalar_one_or_none()
    assert result is None


async def test_oidc_session_requires_user_id(session) -> None:
    oidc = OidcSession(
        user_id=None,
        refresh_token_encrypted=b"r",
        access_token_encrypted=b"a",
        id_token_encrypted=b"i",
        expires_at=_future(),
    )
    session.add(oidc)
    with pytest.raises(IntegrityError):
        await session.flush()
