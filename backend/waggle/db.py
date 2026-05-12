"""Async SQLAlchemy engine + session factory.

WAL-mode is enabled via a connection-level event for SQLite, so that
concurrent readers do not block on a writer.
"""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from .config import get_settings

_engine = None
_session_factory: async_sessionmaker[AsyncSession] | None = None


def _on_connect(dbapi_connection, _connection_record) -> None:
    cursor = dbapi_connection.cursor()
    cursor.execute("PRAGMA journal_mode=WAL")
    cursor.execute("PRAGMA foreign_keys=ON")
    cursor.execute("PRAGMA busy_timeout=5000")
    cursor.close()


def get_engine():
    global _engine, _session_factory
    if _engine is None:
        settings = get_settings()
        url = settings.database_url

        # In-memory databases must use a StaticPool so the same connection
        # is reused — otherwise every query is against an "empty" database.
        if ":memory:" in url or url.endswith("///:memory:"):
            _engine = create_async_engine(
                url, connect_args={"check_same_thread": False}, poolclass=StaticPool
            )
        else:
            # asyncpg server_settings comes from a `?options=-c key=value`-style
            # query-param translated by config._extract_asyncpg_settings_from_url.
            # Used by ZAD to inject e.g. search_path; harmless empty otherwise.
            connect_args: dict[str, object] = {}
            if settings.database_server_settings:
                connect_args["server_settings"] = dict(settings.database_server_settings)
            _engine = create_async_engine(url, pool_pre_ping=True, connect_args=connect_args)

        if url.startswith("sqlite"):
            event.listen(_engine.sync_engine, "connect", _on_connect)

        _session_factory = async_sessionmaker(_engine, expire_on_commit=False)
    return _engine


def get_session_factory() -> async_sessionmaker[AsyncSession]:
    if _session_factory is None:
        get_engine()
    if _session_factory is None:
        raise RuntimeError("session factory not initialized")
    return _session_factory


@asynccontextmanager
async def session_scope() -> AsyncIterator[AsyncSession]:
    factory = get_session_factory()
    async with factory() as session:
        try:
            yield session
            await session.commit()
        except Exception:
            await session.rollback()
            raise


async def get_session() -> AsyncIterator[AsyncSession]:
    """FastAPI dependency — yields a session per request."""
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
