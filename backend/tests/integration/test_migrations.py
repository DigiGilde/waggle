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
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
import sqlalchemy as sa
from sqlalchemy import inspect, text
from sqlalchemy.ext.asyncio import create_async_engine

from alembic import command
from alembic.config import Config
from waggle.config import get_settings
from waggle.models import Base

# The revision under test, and the one it upgrades from.
_BEFORE = "3d025601e502"
_COMPOSITE_FKS = "d9126cb3b4d3"


async def _drop_everything(url: str) -> None:
    """Give the next test an empty database.

    SQLite gets a fresh tmp file per test, so this only has to do real work on
    Postgres - where every test shares one database. Without it, a test that needs
    to start below head silently starts at head (you cannot `upgrade` backwards),
    and the suite's result then depends on test order. pytest-randomly is installed.
    """
    if not url.startswith("postgresql"):
        return
    engine = create_async_engine(url, isolation_level="AUTOCOMMIT")
    try:
        async with engine.connect() as conn:
            await conn.execute(text("DROP SCHEMA public CASCADE"))
            await conn.execute(text("CREATE SCHEMA public"))
    finally:
        await engine.dispose()


@pytest.fixture
def migration_url(tmp_path, monkeypatch) -> str:
    """An empty database for the migration chain to run against.

    alembic/env.py ignores alembic.ini's url and reads get_settings().database_url,
    so the env var is the only lever - and it must carry an async driver, because
    env.py builds an async engine.
    """
    url = os.environ.get("WAGGLE_TEST_MIGRATION_URL", f"sqlite+aiosqlite:///{tmp_path}/m.db")
    asyncio.run(_drop_everything(url))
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


def test_the_sqlite_table_rebuild_keeps_the_partial_draft_index(migration_url):
    """Batch mode rebuilds the table on SQLite. Nothing may fall off it.

    `ux_outgoing_one_draft_per_card` is declared outside __table_args__, after the
    class body, with sqlite_where/postgresql_where. A rebuild that reflects the table
    and forgets the WHERE clause would turn "one draft per card" into "one row per
    card" - a constraint that suddenly rejects every scheduled post - or drop it
    entirely and silently allow a second draft. Neither shows up in a column diff.
    """
    cfg = _alembic_config()
    command.upgrade(cfg, "head")

    def collect(insp) -> dict[str, dict]:
        return {ix["name"]: ix for ix in insp.get_indexes("outgoing_posts")}

    indexes = _reflect(migration_url, collect)

    draft_index = indexes.get("ux_outgoing_one_draft_per_card")
    assert draft_index is not None, "the partial unique index did not survive the rebuild"
    assert draft_index["unique"]
    assert draft_index["column_names"] == ["card_id"]
    # The WHERE clause is what makes it partial. Without it the index would reject a
    # second scheduled post on the same card. Reflected under a dialect-specific key,
    # and as a SQLAlchemy clause object - so compare against None explicitly rather
    # than testing truthiness, which those objects refuse.
    options = draft_index.get("dialect_options", {})
    predicate = options.get("sqlite_where")
    if predicate is None:
        predicate = options.get("postgresql_where")
    assert predicate is not None, "the index lost its WHERE clause and now constrains every row"

    assert "ix_outgoing_due" in indexes
    assert "ix_outgoing_card_state" in indexes


async def _outgoing_rows(url: str) -> dict[str, tuple[str, str | None]]:
    engine = create_async_engine(url)
    try:
        async with engine.connect() as conn:
            result = await conn.execute(text("SELECT id, user_id, account_id FROM outgoing_posts"))
            return {row[0]: (row[1], row[2]) for row in result.fetchall()}
    finally:
        await engine.dispose()


def test_the_backfill_repairs_rows_the_new_constraints_would_reject(migration_url):
    """The riskiest code in the revision, and coverage says nothing about it.

    alembic/versions/ sits outside the coverage source, so the 100% gate never looks
    at the backfill loop. It runs at application startup: if it leaves behind a row
    the new FKs reject, the pod does not boot.

    Three rows the old schema happily allowed:
      - one whose owner is not its card's owner. The runner has always sent such a row
        with the CARD owner's token, so aligning the row changes no behaviour.
      - one pointing at someone else's account. No safe repair exists, so it must be
        nulled: the row then lands visibly in Verzendproblemen instead of departing
        with the wrong token.
      - one with no account at all, which must inherit the card's.
    """
    cfg = _alembic_config()
    command.upgrade(cfg, _BEFORE)

    # Typed selectables, so bytea/JSON/timestamp land correctly on both dialects.
    # Raw SQL would need SQLite's X'00' here and Postgres's '\x00' there.
    users = sa.table(
        "users",
        sa.column("id", sa.String),
        sa.column("oidc_sub", sa.String),
        sa.column("email", sa.String),
        sa.column("terms_version", sa.Integer),
        sa.column("created_at", sa.DateTime(timezone=True)),
        sa.column("updated_at", sa.DateTime(timezone=True)),
    )
    accounts = sa.table(
        "connected_accounts",
        sa.column("id", sa.String),
        sa.column("user_id", sa.String),
        sa.column("provider", sa.String),
        sa.column("base_url", sa.String),
        sa.column("token_encrypted", sa.LargeBinary),
        sa.column("meta", sa.JSON),
        sa.column("status", sa.String),
        sa.column("consecutive_sync_failures", sa.Integer),
        sa.column("created_at", sa.DateTime(timezone=True)),
        sa.column("updated_at", sa.DateTime(timezone=True)),
    )
    cards = sa.table(
        "cards",
        sa.column("id", sa.String),
        sa.column("user_id", sa.String),
        sa.column("account_id", sa.String),
        sa.column("source", sa.String),
        sa.column("source_id", sa.String),
        sa.column("track", sa.String),
        sa.column("position", sa.Integer),
        sa.column("cleanup_status", sa.String),
        sa.column("cleanup_attempts", sa.Integer),
        sa.column("source_data", sa.JSON),
        sa.column("notes", sa.String),
        sa.column("created_at", sa.DateTime(timezone=True)),
        sa.column("updated_at", sa.DateTime(timezone=True)),
    )
    outgoing = sa.table(
        "outgoing_posts",
        sa.column("id", sa.String),
        sa.column("user_id", sa.String),
        sa.column("card_id", sa.String),
        sa.column("account_id", sa.String),
        sa.column("state", sa.String),
        sa.column("content", sa.String),
        sa.column("sequence", sa.Integer),
        sa.column("abort_on_thread_change", sa.Boolean),
        sa.column("files", sa.JSON),
        sa.column("mark_card_done_on_send", sa.Boolean),
        sa.column("sending_attempts", sa.Integer),
        sa.column("created_at", sa.DateTime(timezone=True)),
        sa.column("updated_at", sa.DateTime(timezone=True)),
    )
    now = datetime(2026, 1, 1, tzinfo=UTC)

    def _post(post_id: str, owner: str, account_id: str | None) -> dict[str, Any]:
        return {
            "id": post_id,
            "user_id": owner,
            "card_id": "card-a",
            "account_id": account_id,
            "state": "scheduled",
            "content": "x",
            "sequence": 0,
            "abort_on_thread_change": False,
            "files": [],
            "mark_card_done_on_send": False,
            "sending_attempts": 0,
            "created_at": now,
            "updated_at": now,
        }

    async def seed() -> None:
        engine = create_async_engine(migration_url)
        try:
            async with engine.begin() as conn:
                await conn.execute(
                    users.insert(),
                    [
                        {
                            "id": "u-a",
                            "oidc_sub": "sub-a",
                            "email": "a@example.com",
                            "terms_version": 1,
                            "created_at": now,
                            "updated_at": now,
                        },
                        {
                            "id": "u-b",
                            "oidc_sub": "sub-b",
                            "email": "b@example.com",
                            "terms_version": 1,
                            "created_at": now,
                            "updated_at": now,
                        },
                    ],
                )
                await conn.execute(
                    accounts.insert(),
                    [
                        {
                            "id": f"acc-{suffix}",
                            "user_id": f"u-{suffix}",
                            "provider": "mattermost",
                            "base_url": f"https://{suffix}.example",
                            "token_encrypted": b"\x00",
                            "meta": {},
                            "status": "ok",
                            "consecutive_sync_failures": 0,
                            "created_at": now,
                            "updated_at": now,
                        }
                        for suffix in ("a", "b")
                    ],
                )
                await conn.execute(
                    cards.insert(),
                    {
                        "id": "card-a",
                        "user_id": "u-a",
                        "account_id": "acc-a",
                        "source": "mattermost",
                        "source_id": "p1",
                        "track": "inbox",
                        "position": 100,
                        "cleanup_status": "not_applicable",
                        "cleanup_attempts": 0,
                        "source_data": {},
                        "notes": "",
                        "created_at": now,
                        "updated_at": now,
                    },
                )
                await conn.execute(
                    outgoing.insert(),
                    [
                        _post("op-mismatched-owner", "u-b", "acc-a"),
                        _post("op-foreign-account", "u-a", "acc-b"),
                        _post("op-no-account", "u-a", None),
                    ],
                )
        finally:
            await engine.dispose()

    asyncio.run(seed())

    # If the backfill misses a row, creating the FKs below raises and this call fails.
    command.upgrade(cfg, _COMPOSITE_FKS)

    rows = asyncio.run(_outgoing_rows(migration_url))

    assert rows["op-mismatched-owner"] == (
        "u-a",
        "acc-a",
    ), "a row's owner must be aligned with its card's owner"
    assert rows["op-foreign-account"] == (
        "u-a",
        None,
    ), "an account belonging to someone else must be nulled, not kept"
    assert rows["op-no-account"] == (
        "u-a",
        "acc-a",
    ), "a row without an account must inherit the card's"
