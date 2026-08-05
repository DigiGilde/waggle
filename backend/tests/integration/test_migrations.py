"""Alembic migrations run, roll back, and land on the same schema as the models.

The rest of the suite builds its schema with `Base.metadata.create_all`
(tests/conftest.py), so nothing else here ever executes a migration. A revision
that is wrong, missing, or out of step with the models would still show a green
test run. This is the only test that catches that.

File-backed on purpose: alembic/env.py builds its own engine from
`get_settings().database_url`, and an in-memory SQLite URL hands every connection
a fresh, empty database.

To run the same assertions against Postgres, point WAGGLE_TEST_MIGRATION_URL at a
**throwaway** database - the fixture wipes it:

    createdb -h localhost -U waggle waggle_migrations
    WAGGLE_TEST_MIGRATION_URL=postgresql+asyncpg://waggle:waggle@localhost:5432/waggle_migrations \\
      uv run pytest tests/integration/test_migrations.py

Never the compose.dev.yaml database (`.../waggle`): that is your dev data, and the
fixture would drop it without a word. _assert_throwaway refuses, but the name is the
only thing standing between the two.
"""

import asyncio
import os
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import pytest
import sqlalchemy as sa
from sqlalchemy import inspect, text
from sqlalchemy.ext.asyncio import create_async_engine

from alembic import command
from alembic.autogenerate import compare_metadata
from alembic.config import Config
from alembic.migration import MigrationContext
from waggle.config import get_settings
from waggle.models import Base

# The revision under test, and the one it upgrades from.
_BEFORE = "c1f0a7d92b41"
_COMPOSITE_FKS = "d9126cb3b4d3"

# A database this test is allowed to wipe. CI creates `waggle_migrations`.
_THROWAWAY_SUFFIXES = ("_migrations", "_test")


def _assert_throwaway(url: str) -> None:
    """Refuse to wipe anything that is not obviously a scratch database.

    The drop below is DROP SCHEMA public CASCADE. Aimed at compose.dev.yaml's `waggle`
    database it takes the developer's dev data with it - and the test still passes, so
    nothing tells them. The database name is the only guard rail here, so it has to be
    a real one.
    """
    name = urlsplit(url).path.lstrip("/")
    if not name.endswith(_THROWAWAY_SUFFIXES):
        raise RuntimeError(
            f"WAGGLE_TEST_MIGRATION_URL points at database {name!r}, and this test would wipe"
            f" it with DROP SCHEMA public CASCADE. Use a throwaway database whose name ends in"
            f" {' or '.join(_THROWAWAY_SUFFIXES)} (CI uses 'waggle_migrations')."
        )


async def _drop_everything(url: str) -> None:
    """Give the next test an empty database.

    SQLite gets a fresh tmp file per test, so this only does real work on Postgres,
    where every test shares one database. Without it, a test that has to start *below*
    head silently starts *at* head - you cannot upgrade backwards - and then passes
    while proving nothing.
    """
    if not url.startswith("postgresql"):
        return
    _assert_throwaway(url)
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
    # In-process run: keep env.py from re-configuring logging (see alembic/env.py).
    cfg.attributes["configure_logger"] = False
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


def test_in_process_migration_preserves_logging_pipeline(migration_url):
    """env.py's fileConfig must not run for in-process migrations: it used to
    strip the app's redacting root handler and disable existing loggers on
    every boot. Assert the pipeline survives a real `upgrade head`."""
    import io
    import logging

    from waggle.logging_config import configure_logging

    configure_logging()
    root = logging.getLogger()
    handler_before = root.handlers[0]

    command.upgrade(_alembic_config(), "head")

    assert root.handlers[0] is handler_before
    assert not logging.getLogger("waggle.api.me").disabled
    assert not logging.getLogger("uvicorn.access").disabled

    stream = io.StringIO()
    old_stream = handler_before.setStream(stream)
    try:
        logging.getLogger("waggle.post_migration_test").warning("token=post-migration-secret")
    finally:
        handler_before.setStream(old_stream)
    out = stream.getvalue()
    assert "post-migration-secret" not in out
    assert "REDACTED" in out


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
    """`upgrade head` produces exactly the schema the models declare.

    Without this, a model change with no matching revision ships happily: the rest of
    the suite builds its schema straight from the models and never notices.

    Uses alembic's own autogenerate diff rather than a column-name comparison. A
    column diff is far too weak here: it would wave through a revision that forgot a
    unique constraint, an index, or a foreign key - and a composite FK whose parent
    lacks the matching unique key is perfectly valid DDL that simply rejects every
    INSERT. That is the kind of thing that only surfaces in production.
    """
    cfg = _alembic_config()
    command.upgrade(cfg, "head")

    def diff(sync_conn) -> list:
        context = MigrationContext.configure(sync_conn)
        return list(compare_metadata(context, Base.metadata))

    diffs = _reflect(migration_url, lambda insp: diff(insp.bind))

    assert diffs == [], f"the migrated schema drifted from the models: {diffs}"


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


# Typed selectables so bytea/JSON/timestamptz land correctly on both dialects. Raw SQL
# would need SQLite's X'00' here and Postgres's '\x00' there, and a naive DateTime would
# be rejected by Postgres (every column in this project is DateTime(timezone=True)).
def _seed_tables() -> tuple[sa.TableClause, ...]:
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
    return users, accounts, cards, outgoing


def _user_row(user_id: str, now: datetime) -> dict[str, Any]:
    return {
        "id": user_id,
        "oidc_sub": f"sub-{user_id}",
        "email": f"{user_id}@example.com",
        "terms_version": 1,
        "created_at": now,
        "updated_at": now,
    }


def _account_row(suffix: str, now: datetime) -> dict[str, Any]:
    return {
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


def _card_row(card_id: str, owner: str, account_id: str, now: datetime) -> dict[str, Any]:
    return {
        "id": card_id,
        "user_id": owner,
        "account_id": account_id,
        "source": "mattermost",
        "source_id": f"p-{card_id}",
        "track": "inbox",
        "position": 100,
        "cleanup_status": "not_applicable",
        "cleanup_attempts": 0,
        "source_data": {},
        "notes": "",
        "created_at": now,
        "updated_at": now,
    }


def _post_row(
    post_id: str, owner: str, card_id: str, account_id: str | None, now: datetime
) -> dict[str, Any]:
    return {
        "id": post_id,
        "user_id": owner,
        "card_id": card_id,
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


async def _integrity_violations(url: str) -> list:
    """Rows that break a foreign key, asked of the database itself.

    Needed because "the FK creation would have raised" is not true on SQLite: batch
    mode rebuilds the table and alembic's own engine never turns FK enforcement on, so
    a bad row sails straight through the upgrade. Postgres validates on ADD CONSTRAINT;
    SQLite has to be asked afterwards.
    """
    engine = create_async_engine(url)
    try:
        async with engine.connect() as conn:
            if url.startswith("postgresql"):
                # ADD CONSTRAINT already validated every existing row, or the upgrade
                # would have raised. Nothing left to check.
                return []
            return list((await conn.execute(text("PRAGMA foreign_key_check"))).fetchall())
    finally:
        await engine.dispose()


def test_the_migrated_schema_actually_accepts_and_rejects_rows(migration_url):
    """The constraints work on a MIGRATED database, not just on a create_all one.

    Everything else here compares DDL, and test_cross_tenant_outgoing.py builds its
    schema from the models. So the two halves never meet, and one specific failure
    slips between them: a composite FK whose parent table lacks the matching UNIQUE key
    is valid DDL and reflects fine - it just makes every INSERT fail with "foreign key
    mismatch". Remove ux_cards_id_user from the revision and every other test in this
    file still passes.
    """
    cfg = _alembic_config()
    command.upgrade(cfg, "head")

    now = datetime(2026, 1, 1, tzinfo=UTC)
    users, accounts, cards, outgoing = _seed_tables()

    async def exercise() -> tuple[bool, bool]:
        engine = create_async_engine(migration_url)
        try:
            async with engine.begin() as conn:
                if migration_url.startswith("sqlite"):
                    await conn.execute(text("PRAGMA foreign_keys=ON"))
                await conn.execute(users.insert(), _user_row("u-a", now))
                await conn.execute(users.insert(), _user_row("u-b", now))
                await conn.execute(accounts.insert(), _account_row("a", now))
                await conn.execute(accounts.insert(), _account_row("b", now))
                await conn.execute(cards.insert(), _card_row("card-a", "u-a", "acc-a", now))

                await conn.execute(
                    outgoing.insert(), _post_row("op-ok", "u-a", "card-a", "acc-a", now)
                )
                accepted = True

            rejected = False
            engine2 = create_async_engine(migration_url)
            try:
                async with engine2.begin() as conn:
                    if migration_url.startswith("sqlite"):
                        await conn.execute(text("PRAGMA foreign_keys=ON"))
                    try:
                        await conn.execute(
                            outgoing.insert(),
                            # u-b's row pointing at u-a's card: the composite FK must stop it.
                            _post_row("op-stolen", "u-b", "card-a", "acc-b", now),
                        )
                    except sa.exc.IntegrityError:
                        rejected = True
            finally:
                await engine2.dispose()

            return accepted, rejected
        finally:
            await engine.dispose()

    accepted, rejected = asyncio.run(exercise())

    assert accepted, "a legitimate row must be insertable into the migrated schema"
    assert rejected, "the migrated schema must reject a row pointing at another user's card"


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

    alembic/versions/ sits outside the coverage source, so the 100% gate never looks at
    the backfill loop. It runs at application startup: a row it leaves behind that the
    new FKs reject is a pod that will not boot on Postgres, and a silent cross-tenant
    row on SQLite.

    Three rows the old schema happily allowed:
      - one whose owner is not its card's owner. The runner has always sent such a row
        with the CARD owner's token, so aligning the row changes no behaviour.
      - one pointing at someone else's account. No safe repair exists, so it must be
        nulled: the row then lands visibly in Verzendproblemen instead of departing
        with the wrong token.
      - one with no account at all, which must inherit the card's.

    The integrity check at the end is not decoration. On SQLite the upgrade would NOT
    have raised on a missed row - batch mode rebuilds the table and alembic's engine
    never turns FK enforcement on - so without asking the database afterwards, this
    test would pass with the backfill loop deleted.
    """
    cfg = _alembic_config()
    command.upgrade(cfg, _BEFORE)

    users, accounts, cards, outgoing = _seed_tables()
    now = datetime(2026, 1, 1, tzinfo=UTC)

    async def seed() -> None:
        engine = create_async_engine(migration_url)
        try:
            async with engine.begin() as conn:
                await conn.execute(users.insert(), [_user_row("u-a", now), _user_row("u-b", now)])
                await conn.execute(
                    accounts.insert(), [_account_row("a", now), _account_row("b", now)]
                )
                await conn.execute(cards.insert(), _card_row("card-a", "u-a", "acc-a", now))
                await conn.execute(
                    outgoing.insert(),
                    [
                        _post_row("op-mismatched-owner", "u-b", "card-a", "acc-a", now),
                        _post_row("op-foreign-account", "u-a", "card-a", "acc-b", now),
                        _post_row("op-no-account", "u-a", "card-a", None, now),
                    ],
                )
        finally:
            await engine.dispose()

    asyncio.run(seed())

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

    violations = asyncio.run(_integrity_violations(migration_url))
    assert violations == [], f"the migrated database still holds rows the FKs reject: {violations}"


def _cl_outgoing() -> sa.TableClause:
    """outgoing_posts with the new-message target columns (the seed def omits them)."""
    return sa.table(
        "outgoing_posts",
        sa.column("id", sa.String),
        sa.column("user_id", sa.String),
        sa.column("card_id", sa.String),
        sa.column("account_id", sa.String),
        sa.column("channel_id", sa.String),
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


def _cl_row(post_id, *, card_id, account_id, channel_id, state, now, user_id="u-a"):
    return {
        "id": post_id,
        "user_id": user_id,
        "card_id": card_id,
        "account_id": account_id,
        "channel_id": channel_id,
        "state": state,
        "content": "x",
        "sequence": 0,
        "abort_on_thread_change": False,
        "files": [],
        "mark_card_done_on_send": False,
        "sending_attempts": 0,
        "created_at": now,
        "updated_at": now,
    }


def test_migrated_check_rejects_a_new_message_scheduled_row_without_a_route(migration_url):
    """The ck_outgoing_sendable_has_route invariant works on the MIGRATED schema:
    a scheduled row with no card and no channel+account is refused; one with a
    channel+account is accepted."""
    cfg = _alembic_config()
    command.upgrade(cfg, "head")
    now = datetime(2026, 1, 1, tzinfo=UTC)
    users, accounts, _cards, _outgoing = _seed_tables()
    op = _cl_outgoing()

    async def exercise() -> tuple[bool, bool]:
        engine = create_async_engine(migration_url)
        try:
            async with engine.begin() as conn:
                if migration_url.startswith("sqlite"):
                    await conn.execute(text("PRAGMA foreign_keys=ON"))
                await conn.execute(users.insert(), _user_row("u-a", now))
                await conn.execute(accounts.insert(), _account_row("a", now))
        finally:
            await engine.dispose()

        rejected = False
        engine2 = create_async_engine(migration_url)
        try:
            async with engine2.begin() as conn:
                if migration_url.startswith("sqlite"):
                    await conn.execute(text("PRAGMA foreign_keys=ON"))
                try:
                    await conn.execute(
                        op.insert(),
                        _cl_row(
                            "op-noroute",
                            card_id=None,
                            account_id=None,
                            channel_id=None,
                            state="scheduled",
                            now=now,
                        ),
                    )
                except sa.exc.IntegrityError:
                    rejected = True
        finally:
            await engine2.dispose()

        accepted = False
        engine3 = create_async_engine(migration_url)
        try:
            async with engine3.begin() as conn:
                if migration_url.startswith("sqlite"):
                    await conn.execute(text("PRAGMA foreign_keys=ON"))
                await conn.execute(
                    op.insert(),
                    _cl_row(
                        "op-routed",
                        card_id=None,
                        account_id="acc-a",
                        channel_id="chan-x",
                        state="scheduled",
                        now=now,
                    ),
                )
                accepted = True
        finally:
            await engine3.dispose()
        return rejected, accepted

    rejected, accepted = asyncio.run(exercise())
    assert rejected, "a routeless scheduled new-message row must violate the migrated CHECK"
    assert accepted, "a new-message row with a channel and account must be insertable"


def test_downgrade_deletes_new_message_rows_but_keeps_card_rows(migration_url):
    """The lossy downgrade drops exactly the card_id IS NULL rows the old schema
    cannot hold, and leaves card-bearing rows intact."""
    cfg = _alembic_config()
    command.upgrade(cfg, "head")
    now = datetime(2026, 1, 1, tzinfo=UTC)
    users, accounts, cards, _outgoing = _seed_tables()
    op = _cl_outgoing()

    async def seed() -> None:
        engine = create_async_engine(migration_url)
        try:
            async with engine.begin() as conn:
                if migration_url.startswith("sqlite"):
                    await conn.execute(text("PRAGMA foreign_keys=ON"))
                await conn.execute(users.insert(), _user_row("u-a", now))
                await conn.execute(accounts.insert(), _account_row("a", now))
                await conn.execute(cards.insert(), _card_row("card-a", "u-a", "acc-a", now))
                await conn.execute(
                    op.insert(),
                    _cl_row(
                        "op-card",
                        card_id="card-a",
                        account_id="acc-a",
                        channel_id=None,
                        state="scheduled",
                        now=now,
                    ),
                )
                await conn.execute(
                    op.insert(),
                    _cl_row(
                        "op-new-message",
                        card_id=None,
                        account_id="acc-a",
                        channel_id="chan-x",
                        state="scheduled",
                        now=now,
                    ),
                )
        finally:
            await engine.dispose()

    async def surviving_ids() -> set[str]:
        engine = create_async_engine(migration_url)
        try:
            async with engine.connect() as conn:
                rows = await conn.execute(text("SELECT id FROM outgoing_posts"))
                return {r[0] for r in rows}
        finally:
            await engine.dispose()

    asyncio.run(seed())
    # Explicit target, not "-1": this test is about the new-message revision, and a
    # relative step means a different revision as soon as one lands on top of it.
    command.downgrade(cfg, _COMPOSITE_FKS)
    remaining = asyncio.run(surviving_ids())
    assert remaining == {"op-card"}, "downgrade must drop the new-message row, keep the card row"


def _settings_table() -> sa.TableClause:
    return sa.table(
        "settings",
        sa.column("user_id", sa.String),
        sa.column("sync_interval_seconds", sa.Integer),
        sa.column("theme", sa.String),
        sa.column("open_links_in_desktop_app", sa.Boolean),
        sa.column("hints_seen", sa.JSON),
        sa.column("updated_at", sa.DateTime(timezone=True)),
    )


async def _seed_settings(url: str, user_id: str) -> None:
    """A user plus the settings row every schema from d9126cb3b4d3 onwards accepts."""
    users, *_ = _seed_tables()
    now = datetime(2026, 1, 1, tzinfo=UTC)
    engine = create_async_engine(url)
    try:
        async with engine.begin() as conn:
            await conn.execute(users.insert(), _user_row(user_id, now))
            await conn.execute(
                _settings_table().insert(),
                {
                    "user_id": user_id,
                    "sync_interval_seconds": 300,
                    "theme": "system",
                    "open_links_in_desktop_app": False,
                    "hints_seen": [],
                    "updated_at": now,
                },
            )
    finally:
        await engine.dispose()


async def _retention(url: str, user_id: str) -> tuple[int | None, int | None]:
    engine = create_async_engine(url)
    try:
        async with engine.connect() as conn:
            result = await conn.execute(
                text(
                    "SELECT retention_finished_posts_days, retention_completed_cards_days"
                    " FROM settings WHERE user_id = :uid"
                ),
                {"uid": user_id},
            )
            return tuple(result.one())
    finally:
        await engine.dispose()


def test_existing_settings_rows_end_up_with_retention_off(migration_url):
    """Accounts that predate the retention revision must not start deleting data.

    The columns carry a server default of 90, so the add_column alone would opt every
    existing account into a 90-day sweep it never asked for: the first nightly run
    after deploy would delete completed cards going back years. The UPDATE that
    switches them back off is the whole point of the revision, and coverage says
    nothing about alembic/versions/.
    """
    cfg = _alembic_config()
    command.upgrade(cfg, _COMPOSITE_FKS)

    asyncio.run(_seed_settings(migration_url, "u-old"))

    command.upgrade(cfg, "head")

    assert asyncio.run(_retention(migration_url, "u-old")) == (
        None,
        None,
    ), "an account that existed before the migration must have cleanup switched off"


def test_a_row_created_after_the_migration_defaults_to_90(migration_url):
    """New accounts do opt in, and they get it from the database, not the ORM."""
    cfg = _alembic_config()
    command.upgrade(cfg, "head")

    asyncio.run(_seed_settings(migration_url, "u-new"))

    assert asyncio.run(_retention(migration_url, "u-new")) == (90, 90)
