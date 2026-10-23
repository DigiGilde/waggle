"""Async SQLAlchemy engine + session factory."""

from collections.abc import AsyncGenerator, AsyncIterator
from contextlib import asynccontextmanager

from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from .config import get_settings

_engine = None
_session_factory: async_sessionmaker[AsyncSession] | None = None


def get_engine():
    global _engine, _session_factory
    if _engine is None:
        settings = get_settings()
        # asyncpg server_settings carries DATABASE_SCHEMA (mapped to
        # search_path) for ZAD's Postgres service-binding. Empty otherwise.
        connect_args: dict[str, object] = {}
        if settings.database_server_settings:
            connect_args["server_settings"] = dict(settings.database_server_settings)
        # StatementError.__str__ otherwise appends every bound value, and
        # background loops log str(exc).
        _engine = create_async_engine(
            settings.database_url,
            pool_pre_ping=True,
            connect_args=connect_args,
            hide_parameters=True,
        )
        _session_factory = async_sessionmaker(_engine, expire_on_commit=False)
    return _engine


def get_session_factory() -> async_sessionmaker[AsyncSession]:
    if _session_factory is None:
        get_engine()
    if _session_factory is None:
        raise RuntimeError("session factory not initialized")
    return _session_factory


@asynccontextmanager
async def session_scope() -> AsyncGenerator[AsyncSession]:
    factory = get_session_factory()
    async with factory() as session:
        try:
            yield session
            await session.commit()
        except Exception:
            await session.rollback()
            raise


async def get_session() -> AsyncIterator[AsyncSession]:
    """FastAPI dependency: yields a session per request."""
    factory = get_session_factory()
    async with factory() as session:
        try:
            yield session
        finally:
            await session.close()


def reset_engine_for_tests() -> None:
    """Flush cached engine (call in test-fixtures between tests)."""
    global _engine, _session_factory
    _engine = None
    _session_factory = None
