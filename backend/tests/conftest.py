"""Pytest fixtures: test settings + async in-memory SQLite engine."""

import asyncio
import base64
import contextlib
import os
import secrets
from collections.abc import AsyncIterator

import pytest
import pytest_asyncio
from sqlalchemy import select

# Settings env must be set before importing our modules (BaseSettings reads on init).
os.environ.setdefault("WAGGLE_ENVIRONMENT", "test")
os.environ.setdefault(
    "WAGGLE_SECRET_KEY",
    base64.urlsafe_b64encode(secrets.token_bytes(32)).decode("ascii").rstrip("="),
)
os.environ.setdefault("WAGGLE_DATABASE_URL", "sqlite+aiosqlite:///:memory:")
# Pin allowed-origins so the integration TestClient's "Origin: localhost:5173"
# header is accepted regardless of whatever .env the developer's checkout
# carries. Without this, anyone with a non-default WAGGLE_ALLOWED_ORIGINS in
# their .env sees every mutating-verb test fail with a 403.
os.environ["WAGGLE_ALLOWED_ORIGINS"] = "http://localhost:5173,http://testserver"
# Enable synthetic-dev-user fallback so existing tests (which use the legacy
# {"sub": "waggle-user"} cookie shape) continue to work without Keycloak.
os.environ.setdefault("WAGGLE_DEV_SYNTHETIC_AUTH", "1")


@pytest.fixture(scope="session")
def event_loop():
    loop = asyncio.new_event_loop()
    yield loop
    loop.close()


@pytest_asyncio.fixture
async def session() -> AsyncIterator:
    from waggle.config import get_settings
    from waggle.db import get_session_factory, reset_engine_for_tests
    from waggle.models import Base

    get_settings.cache_clear()
    reset_engine_for_tests()

    from waggle.db import get_engine

    engine = get_engine()
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    factory = get_session_factory()
    async with factory() as s:
        yield s

    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
    await engine.dispose()
    reset_engine_for_tests()


@pytest_asyncio.fixture
async def user_id(session) -> str:
    """Provides the synthetic dev-user id, creating it if absent.

    Use this fixture in unit tests that call service functions requiring a
    user_id parameter.
    """
    from waggle.config import DEV_SYNTHETIC_EMAIL, DEV_SYNTHETIC_OIDC_SUB
    from waggle.models import User
    from waggle.models.base import utcnow

    existing = (
        await session.execute(select(User).where(User.oidc_sub == DEV_SYNTHETIC_OIDC_SUB))
    ).scalar_one_or_none()
    if existing is not None:
        return existing.id
    user = User(
        oidc_sub=DEV_SYNTHETIC_OIDC_SUB,
        email=DEV_SYNTHETIC_EMAIL,
        terms_accepted_at=utcnow(),
        terms_version=1,
    )
    session.add(user)
    await session.flush()
    return user.id


@pytest.fixture
def secret_key_bytes() -> bytes:
    return os.environ["WAGGLE_SECRET_KEY"].encode("ascii")


# ---------------------------------------------------------------------------
# Dialect-portable FK toggle for tests that need to detach a row across an
# enforced foreign-key boundary (e.g. delete the User row but keep its
# OidcSession around to drive a deps.py:113 "user not found" code path).
# SQLite uses PRAGMA, Postgres uses session_replication_role; both require
# the test user to be a SUPERUSER on Postgres - the CI job grants that.
# ---------------------------------------------------------------------------


@contextlib.asynccontextmanager
async def fk_checks_disabled(session):
    """Context manager that disables FK enforcement on the current session.

    Usage:
        async with fk_checks_disabled(session):
            await session.execute(text("DELETE FROM users WHERE id = :uid"), ...)
            await session.commit()
    """
    from sqlalchemy import text

    bind = session.get_bind()
    dialect = bind.dialect.name
    if dialect == "sqlite":
        await session.execute(text("PRAGMA foreign_keys=OFF"))
        try:
            yield
        finally:
            await session.execute(text("PRAGMA foreign_keys=ON"))
    elif dialect == "postgresql":
        await session.execute(text("SET session_replication_role = 'replica'"))
        try:
            yield
        finally:
            await session.execute(text("SET session_replication_role = 'origin'"))
    else:  # pragma: no cover - we only run on sqlite + postgres in CI
        raise RuntimeError(f"fk_checks_disabled: unsupported dialect {dialect!r}")
