"""Alembic migrations run, roll back, and land on the same schema as the models.

The rest of the suite builds its schema with `Base.metadata.create_all`
(tests/conftest.py), so nothing else here ever executes a migration. A revision
that is wrong, missing, or out of step with the models would still show a green
test run. This is the only test that catches that.

File-backed on purpose: alembic/env.py builds its own engine from
`get_settings().database_url`, and an in-memory SQLite URL hands every connection
a fresh, empty database.

Set WAGGLE_TEST_MIGRATION_URL (an async URL, e.g.
postgresql+asyncpg://waggle:waggle@localhost:5432/waggle) to run the same
assertions against Postgres.
"""

import asyncio
import os
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import inspect
from sqlalchemy.ext.asyncio import create_async_engine

from alembic import command
from alembic.config import Config
from waggle.config import get_settings
from waggle.models import Base


@pytest.fixture
def migration_url(tmp_path, monkeypatch) -> str:
    """A throwaway database for the migration chain to run against.

    alembic/env.py ignores alembic.ini's url and reads get_settings().database_url,
    so the env var is the only lever - and it must carry an async driver, because
    env.py builds an async engine.
    """
    url = os.environ.get("WAGGLE_TEST_MIGRATION_URL", f"sqlite+aiosqlite:///{tmp_path}/m.db")
    monkeypatch.setenv("WAGGLE_DATABASE_URL", url)
    get_settings.cache_clear()
    yield url
    get_settings.cache_clear()


def _alembic_config() -> Config:
    backend_root = Path(__file__).resolve().parents[2]
    cfg = Config(str(backend_root / "alembic.ini"))
    cfg.set_main_option("script_location", str(backend_root / "alembic"))
    return cfg


def _reflect(url: str, fn) -> Any:
    """Run a sync SQLAlchemy inspection callable against an async URL."""

    async def _run() -> Any:
        engine = create_async_engine(url)
        try:
            async with engine.connect() as conn:
                return await conn.run_sync(lambda sync_conn: fn(inspect(sync_conn)))
        finally:
            await engine.dispose()

    return asyncio.run(_run())


def _schema(url: str) -> dict[str, set[str]]:
    def collect(insp) -> dict[str, set[str]]:
        return {t: {c["name"] for c in insp.get_columns(t)} for t in insp.get_table_names()}

    tables = _reflect(url, collect)
    # Alembic's own bookkeeping table is not part of the model metadata.
    tables.pop("alembic_version", None)
    return tables


def _foreign_keys(url: str, table: str) -> set[tuple[str, ...]]:
    def collect(insp) -> set[tuple[str, ...]]:
        return {
            (fk["referred_table"], *sorted(fk["constrained_columns"]))
            for fk in insp.get_foreign_keys(table)
        }

    return _reflect(url, collect)


def test_upgrade_downgrade_upgrade_is_stable(migration_url):
    """The chain runs both ways and lands back on the same schema."""
    cfg = _alembic_config()

    command.upgrade(cfg, "head")
    after_first_upgrade = _schema(migration_url)
    assert "outgoing_posts" in after_first_upgrade

    command.downgrade(cfg, "-1")
    command.upgrade(cfg, "head")

    assert _schema(migration_url) == after_first_upgrade


def test_migrated_schema_matches_the_models(migration_url):
    """`upgrade head` produces the tables and columns the models declare.

    Without this, a model change with no matching revision ships happily: the rest
    of the suite builds its schema straight from the models and never notices.
    """
    cfg = _alembic_config()
    command.upgrade(cfg, "head")

    expected = {
        name: {column.name for column in table.columns}
        for name, table in Base.metadata.tables.items()
    }
    assert _schema(migration_url) == expected


def test_composite_tenant_foreign_keys_survive_a_real_migration(migration_url):
    """The cross-tenant guarantee holds after a migration, not just after create_all.

    These two FKs are the only thing standing between the tick-loop and sending one
    user's message with another user's token. A create_all-only suite would not
    notice if the revision forgot them.
    """
    cfg = _alembic_config()
    command.upgrade(cfg, "head")

    fks = _foreign_keys(migration_url, "outgoing_posts")
    assert ("cards", "card_id", "user_id") in fks
    assert ("connected_accounts", "account_id", "user_id") in fks
