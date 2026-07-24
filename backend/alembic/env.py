"""Alembic environment.

Reads the database URL from waggle.config (so a single source of truth, no
duplicated env-vars in alembic.ini), and exposes Base.metadata for autogenerate.
"""

import asyncio
from logging.config import fileConfig

from sqlalchemy import pool
from sqlalchemy.engine import Connection
from sqlalchemy.ext.asyncio import async_engine_from_config

from alembic import context

# Make sure waggle.* is importable when running `alembic ...` from backend/.
from waggle.config import get_settings
from waggle.models import Base  # registers all models on Base.metadata

config = context.config

# Override the URL from alembic.ini with whatever waggle is configured for.
# This is what makes `alembic upgrade head` work transparently against
# SQLite (default) or Postgres (compose / ZAD) without editing alembic.ini.
config.set_main_option("sqlalchemy.url", get_settings().database_url)

# fileConfig is for the standalone `alembic` CLI only. When the app runs
# migrations in-process it sets configure_logger=False: fileConfig's default
# disable_existing_loggers=True would strip the app's redacting root handler
# and disable every already-created logger (waggle, uvicorn) on each boot.
if config.config_file_name is not None and config.attributes.get("configure_logger", True):
    fileConfig(config.config_file_name)

target_metadata = Base.metadata


def run_migrations_offline() -> None:
    """Run migrations in 'offline' mode (emit SQL without a connection)."""
    url = config.get_main_option("sqlalchemy.url")
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
        render_as_batch=url.startswith("sqlite"),
    )

    with context.begin_transaction():
        context.run_migrations()


def do_run_migrations(connection: Connection) -> None:
    # Batch-mode is required on SQLite for ALTER TABLE on existing columns.
    # On Postgres it's a no-op.
    is_sqlite = connection.dialect.name == "sqlite"
    context.configure(
        connection=connection,
        target_metadata=target_metadata,
        render_as_batch=is_sqlite,
    )

    with context.begin_transaction():
        context.run_migrations()


async def run_async_migrations() -> None:
    connectable = async_engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )

    async with connectable.connect() as connection:
        await connection.run_sync(do_run_migrations)

    await connectable.dispose()


def run_migrations_online() -> None:
    asyncio.run(run_async_migrations())


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
