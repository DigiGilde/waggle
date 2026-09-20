"""Alembic migrations run, roll back, and land on the same schema as the models.

The rest of the suite builds its schema with `Base.metadata.create_all`
(tests/conftest.py), so nothing else here ever executes a migration. A revision
that is wrong, missing, or out of step with the models would still show a green
test run. This is the only test that catches that.

Every test gets a database of its own, created and dropped by the fixture. The
server it lands on comes from WAGGLE_TEST_MIGRATION_URL when set, and otherwise
from the suite's own WAGGLE_DATABASE_URL; neither database is written to, they
only serve as the connection to issue CREATE DATABASE over.
"""

import asyncio
import json
import os
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit, urlunsplit
from uuid import NAMESPACE_URL, uuid4, uuid5

import pytest
import sqlalchemy as sa
from alembic.autogenerate import compare_metadata
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.util import sqla_compat
from sqlalchemy import inspect, text
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine

from alembic import command
from tests.conftest import test_schema_name as _schema_name
from waggle.config import get_settings
from waggle.models import Base
from waggle.models.settings import RetentionDays

# The revision under test, and the one it upgrades from.
_BEFORE = "c1f0a7d92b41"
_COMPOSITE_FKS = "d9126cb3b4d3"
_BEFORE_UUID = "30a858a07271"
_BEFORE_TEXT_AND_JSON = "cfd9907438fe"
_TEXT_AND_JSON = "555e7b0d2c46"
_ENUM_CHECKS = "bbb61972ff62"
_BEFORE_AT_REST = "8b41c07ad2e6"
_AT_REST = "e5a9c31d7f02"
_REFS_ONLY = "98aee9976b23"


def _with_database(url: str, name: str) -> str:
    parts = urlsplit(url)
    return urlunsplit(parts._replace(path=f"/{name}"))


async def _run_maintenance(url: str, statement: str) -> None:
    """CREATE/DROP DATABASE cannot run inside a transaction block."""
    engine = create_async_engine(url, isolation_level="AUTOCOMMIT")
    try:
        async with engine.connect() as conn:
            await conn.execute(text(statement))
    finally:
        await engine.dispose()


async def _create_schema(url: str) -> None:
    """DATABASE_SCHEMA is process-wide (tests/conftest.py), so the throwaway
    database needs that schema too, or CREATE TABLE has nowhere to land."""
    engine = _migration_engine(url)
    try:
        async with engine.begin() as conn:
            await conn.execute(text(f'CREATE SCHEMA IF NOT EXISTS "{_schema_name()}"'))
    finally:
        await engine.dispose()


def _migration_engine(url: str) -> AsyncEngine:
    """An engine on the throwaway migration database, with the same
    search_path forwarding waggle/db.py gives the app's own engine.

    A bare create_async_engine(url) would default to the public schema and
    miss the tables entirely, since upgrade head (via env.py) writes into the
    configured schema, not public. This keeps every connection in this file
    on the same footing as production: search_path arrives per connection via
    server_settings, never as a database-wide default.
    """
    return create_async_engine(
        url, connect_args={"server_settings": {"search_path": _schema_name()}}
    )


@pytest.fixture
def migration_url(monkeypatch) -> str:
    """An empty database of its own for the migration chain to run against.

    A database per test, not a schema per test: alembic_version lives in one schema
    per database, so two tests sharing a database would share migration state.
    Pristine state per test is the point - a test that has to start *below* head would
    otherwise silently start *at* head (you cannot upgrade backwards) and pass while
    proving nothing.

    alembic/env.py ignores alembic.ini's url and reads get_settings().database_url,
    so the env var is the only lever - and it must carry an async driver, because
    env.py builds an async engine.
    """
    admin_url = os.environ.get("WAGGLE_TEST_MIGRATION_URL") or os.environ["WAGGLE_DATABASE_URL"]
    name = f"waggle_migration_test_{uuid4().hex[:12]}"
    asyncio.run(_run_maintenance(admin_url, f'CREATE DATABASE "{name}"'))
    url = _with_database(admin_url, name)
    asyncio.run(_create_schema(url))
    monkeypatch.setenv("WAGGLE_DATABASE_URL", url)
    get_settings.cache_clear()
    try:
        yield url
    finally:
        get_settings.cache_clear()
        asyncio.run(_run_maintenance(admin_url, f'DROP DATABASE "{name}" WITH (FORCE)'))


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
        engine = _migration_engine(url)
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


def _type_bound_checks() -> set[tuple[str, str]]:
    """The (table, name) pairs alembic's comparator drops from the metadata side.

    Derived from the metadata with the same predicate alembic uses, so a new
    enum_column() lands here automatically and a hand-written CheckConstraint
    (the two retention ones) never does. Keyed on the table as well as the name,
    so a hand-written CHECK that happens to reuse a name on another table stays
    in the comparison.
    """
    return {
        (table.name, ck.name)
        for table in Base.metadata.tables.values()
        for ck in table.constraints
        if isinstance(ck, sa.CheckConstraint) and sqla_compat._is_type_bound(ck)
    }


def test_migrated_schema_matches_the_models(migration_url):
    """`upgrade head` produces exactly the schema the models declare.

    Without this, a model change with no matching revision ships happily: the rest of
    the suite builds its schema straight from the models and never notices.

    Uses alembic's own autogenerate diff rather than a column-name comparison. A
    column diff is far too weak here: it would wave through a revision that forgot a
    unique constraint, an index, or a foreign key - and a composite FK whose parent
    lacks the matching unique key is perfectly valid DDL that simply rejects every
    INSERT. That is the kind of thing that only surfaces in production.

    The CHECKs that `enum_column()` produces are excluded, because alembic drops
    them from the metadata side of the comparison but not from the reflected
    side: leaving them in would report every one of them as "removed" the moment
    a revision creates it. That blindness is exactly why
    test_the_migrated_schema_carries_every_enum_check_constraint exists.
    """
    cfg = _alembic_config()
    command.upgrade(cfg, "head")
    type_bound = _type_bound_checks()

    def include(obj, name, type_, _reflected, _compare_to) -> bool:
        return not (type_ == "check_constraint" and (obj.table.name, name) in type_bound)

    def diff(sync_conn) -> list:
        context = MigrationContext.configure(sync_conn, opts={"include_object": include})
        return list(compare_metadata(context, Base.metadata))

    diffs = _reflect(migration_url, lambda insp: diff(insp.bind))

    assert diffs == [], f"the migrated schema drifted from the models: {diffs}"


async def _index_def(url: str, index_name: str) -> str | None:
    engine = _migration_engine(url)
    try:
        async with engine.connect() as conn:
            result = await conn.execute(
                text("SELECT indexdef FROM pg_indexes WHERE indexname = :name"),
                {"name": index_name},
            )
            row = result.first()
            return row[0] if row else None
    finally:
        await engine.dispose()


def test_the_migrated_draft_index_keeps_its_partial_predicate(migration_url):
    """ux_outgoing_one_draft_per_card must stay a PARTIAL unique index.

    Alembic's autogenerate diff (compare_metadata, used by
    test_migrated_schema_matches_the_models above) does not compare index
    predicates: a revision that recreates this index as a plain unique index on
    card_id, dropping the "WHERE state = 'draft'" clause, produces an empty
    diff. That silently turns "at most one draft per card" into "at most one
    row per card", rejecting every second scheduled post for a card. Only a
    direct catalog check catches it.
    """
    cfg = _alembic_config()
    command.upgrade(cfg, "head")

    indexdef = asyncio.run(_index_def(migration_url, "ux_outgoing_one_draft_per_card"))

    assert indexdef is not None, "ux_outgoing_one_draft_per_card must exist"
    assert "WHERE" in indexdef, "the index must stay partial, not a plain unique index"
    assert "draft" in indexdef, "the predicate must restrict to draft rows"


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


_UUID = sa.Uuid(as_uuid=False)


# Head-era rows carry real ciphertext (not placeholder bytes): downgrade tests
# walk back through the at-rest revision, whose decrypt must succeed.
def _enc_card_json(value: Any) -> bytes:
    from waggle.crypto import CARD_CONTENT_DOMAIN, fernet_for_domain

    return fernet_for_domain(CARD_CONTENT_DOMAIN, os.environ["WAGGLE_SECRET_KEY"]).encrypt(
        json.dumps(value).encode()
    )


def _enc_card_text(value: str) -> bytes:
    from waggle.crypto import CARD_CONTENT_DOMAIN, fernet_for_domain

    return fernet_for_domain(CARD_CONTENT_DOMAIN, os.environ["WAGGLE_SECRET_KEY"]).encrypt(
        value.encode()
    )


def _enc_out_text(value: str) -> bytes:
    from waggle.crypto import OUTGOING_CONTENT_DOMAIN, fernet_for_domain

    return fernet_for_domain(OUTGOING_CONTENT_DOMAIN, os.environ["WAGGLE_SECRET_KEY"]).encrypt(
        value.encode()
    )


# Typed selectables so bytea/JSON/timestamptz land correctly: raw SQL would need a
# '\x00' literal for the bytea column, and a naive DateTime is rejected outright (every
# datetime column in this project is DateTime(timezone=True)).
#
# id_type has to match the revision under test: asyncpg binds a uuid parameter as uuid,
# which a varchar(36) column refuses, and vice versa. Tests that seed below
# cfd9907438fe pass sa.String.
def _seed_tables(
    id_type: Any = _UUID, *, plaintext_content: bool = False
) -> tuple[sa.TableClause, ...]:
    content_text = sa.String if plaintext_content else sa.LargeBinary
    content_json = sa.JSON if plaintext_content else sa.LargeBinary
    users = sa.table(
        "users",
        sa.column("id", id_type),
        sa.column("oidc_sub", sa.String),
        sa.column("email", sa.String),
        sa.column("terms_version", sa.Integer),
        sa.column("created_at", sa.DateTime(timezone=True)),
        sa.column("updated_at", sa.DateTime(timezone=True)),
    )
    accounts = sa.table(
        "connected_accounts",
        sa.column("id", id_type),
        sa.column("user_id", id_type),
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
        sa.column("id", id_type),
        sa.column("user_id", id_type),
        sa.column("account_id", id_type),
        sa.column("source", sa.String),
        sa.column("source_id", sa.String),
        sa.column("track", sa.String),
        sa.column("position", sa.Integer),
        sa.column("cleanup_status", sa.String),
        sa.column("cleanup_attempts", sa.Integer),
        sa.column("source_data", content_json),
        sa.column("notes", content_text),
        sa.column("created_at", sa.DateTime(timezone=True)),
        sa.column("updated_at", sa.DateTime(timezone=True)),
    )
    outgoing = sa.table(
        "outgoing_posts",
        sa.column("id", id_type),
        sa.column("user_id", id_type),
        sa.column("card_id", id_type),
        sa.column("account_id", id_type),
        sa.column("state", sa.String),
        sa.column("content", content_text),
        sa.column("sequence", sa.Integer),
        sa.column("abort_on_thread_change", sa.Boolean),
        sa.column("files", sa.JSON),
        sa.column("mark_card_done_on_send", sa.Boolean),
        sa.column("sending_attempts", sa.Integer),
        sa.column("created_at", sa.DateTime(timezone=True)),
        sa.column("updated_at", sa.DateTime(timezone=True)),
    )
    return users, accounts, cards, outgoing


def _id(label: str | None) -> str | None:
    """A stable UUID for a readable label.

    The identifier columns are native uuid from cfd9907438fe onwards, so a seed
    row cannot carry "u-a" any more. Keeping the labels at the call sites and
    hashing them here leaves the tests readable and their intent visible.
    """
    return None if label is None else str(uuid5(NAMESPACE_URL, label))


def _user_row(user_id: str, now: datetime) -> dict[str, Any]:
    return {
        "id": _id(user_id),
        "oidc_sub": f"sub-{user_id}",
        "email": f"{user_id}@example.com",
        "terms_version": 1,
        "created_at": now,
        "updated_at": now,
    }


def _account_row(suffix: str, now: datetime) -> dict[str, Any]:
    return {
        "id": _id(f"acc-{suffix}"),
        "user_id": _id(f"u-{suffix}"),
        "provider": "mattermost",
        "base_url": f"https://{suffix}.example",
        "token_encrypted": b"\x00",
        "meta": {},
        "status": "ok",
        "consecutive_sync_failures": 0,
        "created_at": now,
        "updated_at": now,
    }


def _card_row(
    card_id: str,
    owner: str,
    account_id: str,
    now: datetime,
    *,
    plaintext_content: bool = False,
    # "inbox" is the pre-rename value: it stays the default because most
    # callers seed at a historical checkpoint that predates the rename.
    track: str = "inbox",
) -> dict[str, Any]:
    return {
        "id": _id(card_id),
        "user_id": _id(owner),
        "account_id": _id(account_id),
        "source": "mattermost",
        "source_id": f"p-{card_id}",
        "track": track,
        "position": 100,
        "cleanup_status": "not_applicable",
        "cleanup_attempts": 0,
        "source_data": {} if plaintext_content else _enc_card_json({}),
        "notes": "" if plaintext_content else _enc_card_text(""),
        "created_at": now,
        "updated_at": now,
    }


def _post_row(
    post_id: str,
    owner: str,
    card_id: str,
    account_id: str | None,
    now: datetime,
    *,
    plaintext_content: bool = False,
) -> dict[str, Any]:
    return {
        "id": _id(post_id),
        "user_id": _id(owner),
        "card_id": _id(card_id),
        "account_id": _id(account_id),
        "state": "scheduled",
        "content": "x" if plaintext_content else _enc_out_text("x"),
        "sequence": 0,
        "abort_on_thread_change": False,
        "files": [],
        "mark_card_done_on_send": False,
        "sending_attempts": 0,
        "created_at": now,
        "updated_at": now,
    }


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
        engine = _migration_engine(migration_url)
        try:
            async with engine.begin() as conn:
                await conn.execute(users.insert(), _user_row("u-a", now))
                await conn.execute(users.insert(), _user_row("u-b", now))
                await conn.execute(accounts.insert(), _account_row("a", now))
                await conn.execute(accounts.insert(), _account_row("b", now))
                await conn.execute(
                    cards.insert(), _card_row("card-a", "u-a", "acc-a", now, track="todo")
                )

                await conn.execute(
                    outgoing.insert(), _post_row("op-ok", "u-a", "card-a", "acc-a", now)
                )
                accepted = True

            rejected = False
            engine2 = _migration_engine(migration_url)
            try:
                async with engine2.begin() as conn:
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
    engine = _migration_engine(url)
    try:
        async with engine.connect() as conn:
            result = await conn.execute(text("SELECT id, user_id, account_id FROM outgoing_posts"))
            # str(): a uuid column comes back as uuid.UUID, a varchar one as str.
            return {
                str(row[0]): (str(row[1]), None if row[2] is None else str(row[2]))
                for row in result.fetchall()
            }
    finally:
        await engine.dispose()


def test_the_backfill_repairs_rows_the_new_constraints_would_reject(migration_url):
    """The riskiest code in the revision, and coverage says nothing about it.

    alembic/versions/ sits outside the coverage source, so the 100% gate never looks at
    the backfill loop. It runs at application startup: a row it leaves behind that the
    new FKs reject is a pod that will not boot.

    Three rows the old schema happily allowed:
      - one whose owner is not its card's owner. The runner has always sent such a row
        with the CARD owner's token, so aligning the row changes no behaviour.
      - one pointing at someone else's account. No safe repair exists, so it must be
        nulled: the row then lands visibly in Verzendproblemen instead of departing
        with the wrong token.
      - one with no account at all, which must inherit the card's.

    A row the backfill misses makes the ADD CONSTRAINT in the same revision raise, so
    the upgrade below is itself the check: delete the backfill loop and this test stops
    getting as far as its assertions.
    """
    cfg = _alembic_config()
    command.upgrade(cfg, _BEFORE)

    users, accounts, cards, outgoing = _seed_tables(sa.String, plaintext_content=True)
    now = datetime(2026, 1, 1, tzinfo=UTC)

    async def seed() -> None:
        engine = _migration_engine(migration_url)
        try:
            async with engine.begin() as conn:
                await conn.execute(users.insert(), [_user_row("u-a", now), _user_row("u-b", now)])
                await conn.execute(
                    accounts.insert(), [_account_row("a", now), _account_row("b", now)]
                )
                await conn.execute(
                    cards.insert(), _card_row("card-a", "u-a", "acc-a", now, plaintext_content=True)
                )
                await conn.execute(
                    outgoing.insert(),
                    [
                        _post_row(
                            "op-mismatched-owner",
                            "u-b",
                            "card-a",
                            "acc-a",
                            now,
                            plaintext_content=True,
                        ),
                        _post_row(
                            "op-foreign-account",
                            "u-a",
                            "card-a",
                            "acc-b",
                            now,
                            plaintext_content=True,
                        ),
                        _post_row(
                            "op-no-account", "u-a", "card-a", None, now, plaintext_content=True
                        ),
                    ],
                )
        finally:
            await engine.dispose()

    asyncio.run(seed())

    command.upgrade(cfg, _COMPOSITE_FKS)

    rows = asyncio.run(_outgoing_rows(migration_url))

    assert rows[_id("op-mismatched-owner")] == (
        _id("u-a"),
        _id("acc-a"),
    ), "a row's owner must be aligned with its card's owner"
    assert rows[_id("op-foreign-account")] == (
        _id("u-a"),
        None,
    ), "an account belonging to someone else must be nulled, not kept"
    assert rows[_id("op-no-account")] == (
        _id("u-a"),
        _id("acc-a"),
    ), "a row without an account must inherit the card's"


def _cl_outgoing() -> sa.TableClause:
    """outgoing_posts with the new-message target columns (the seed def omits them)."""
    return sa.table(
        "outgoing_posts",
        sa.column("id", _UUID),
        sa.column("user_id", _UUID),
        sa.column("card_id", _UUID),
        sa.column("account_id", _UUID),
        sa.column("channel_id", sa.String),
        sa.column("state", sa.String),
        sa.column("content", sa.LargeBinary),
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
        "id": _id(post_id),
        "user_id": _id(user_id),
        "card_id": _id(card_id),
        "account_id": _id(account_id),
        "channel_id": channel_id,
        "state": state,
        "content": _enc_out_text("x"),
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
        engine = _migration_engine(migration_url)
        try:
            async with engine.begin() as conn:
                await conn.execute(users.insert(), _user_row("u-a", now))
                await conn.execute(accounts.insert(), _account_row("a", now))
        finally:
            await engine.dispose()

        rejected = False
        engine2 = _migration_engine(migration_url)
        try:
            async with engine2.begin() as conn:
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
        engine3 = _migration_engine(migration_url)
        try:
            async with engine3.begin() as conn:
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
        engine = _migration_engine(migration_url)
        try:
            async with engine.begin() as conn:
                await conn.execute(users.insert(), _user_row("u-a", now))
                await conn.execute(accounts.insert(), _account_row("a", now))
                await conn.execute(
                    cards.insert(), _card_row("card-a", "u-a", "acc-a", now, track="todo")
                )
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
        engine = _migration_engine(migration_url)
        try:
            async with engine.connect() as conn:
                rows = await conn.execute(text("SELECT id FROM outgoing_posts"))
                return {str(r[0]) for r in rows}
        finally:
            await engine.dispose()

    asyncio.run(seed())
    # Explicit target, not "-1": this test is about the new-message revision, and a
    # relative step means a different revision as soon as one lands on top of it.
    command.downgrade(cfg, _COMPOSITE_FKS)
    remaining = asyncio.run(surviving_ids())
    assert remaining == {_id("op-card")}, (
        "downgrade must drop the new-message row, keep the card row"
    )


def _settings_table(id_type: Any = _UUID) -> sa.TableClause:
    return sa.table(
        "settings",
        sa.column("user_id", id_type),
        sa.column("sync_interval_seconds", sa.Integer),
        sa.column("theme", sa.String),
        sa.column("open_links_in_desktop_app", sa.Boolean),
        sa.column("hints_seen", sa.JSON),
        sa.column("updated_at", sa.DateTime(timezone=True)),
    )


async def _seed_settings(url: str, user_id: str, id_type: Any = _UUID) -> None:
    """A user plus the settings row every schema from d9126cb3b4d3 onwards accepts."""
    users, *_ = _seed_tables(id_type)
    now = datetime(2026, 1, 1, tzinfo=UTC)
    engine = _migration_engine(url)
    try:
        async with engine.begin() as conn:
            await conn.execute(users.insert(), _user_row(user_id, now))
            await conn.execute(
                _settings_table(id_type).insert(),
                {
                    "user_id": _id(user_id),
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
    engine = _migration_engine(url)
    try:
        async with engine.connect() as conn:
            result = await conn.execute(
                text(
                    "SELECT retention_finished_posts_days, retention_completed_cards_days"
                    " FROM settings WHERE user_id = :uid"
                ),
                {"uid": _id(user_id)},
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

    asyncio.run(_seed_settings(migration_url, "u-old", sa.String))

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


_UUID_COLUMNS = {
    ("users", "id"),
    ("cards", "id"),
    ("cards", "user_id"),
    ("cards", "account_id"),
    ("connected_accounts", "id"),
    ("connected_accounts", "user_id"),
    ("outgoing_posts", "id"),
    ("outgoing_posts", "user_id"),
    ("outgoing_posts", "card_id"),
    ("outgoing_posts", "account_id"),
    ("oidc_sessions", "id"),
    ("oidc_sessions", "user_id"),
    ("audit_events", "id"),
    ("audit_events", "user_id"),
    ("settings", "user_id"),
    ("sync_logs", "user_id"),
    ("sync_logs", "account_id"),
}


async def _column_types(url: str) -> dict[tuple[str, str], tuple[str, int | None]]:
    engine = _migration_engine(url)
    try:
        async with engine.connect() as conn:
            rows = (
                await conn.execute(
                    text(
                        "SELECT table_name, column_name, data_type, character_maximum_length "
                        "FROM information_schema.columns "
                        "WHERE table_schema = current_schema()"
                    )
                )
            ).all()
    finally:
        await engine.dispose()
    return {(t, c): (d, n) for t, c, d, n in rows}


def test_identifier_columns_are_native_uuid(migration_url):
    """String(36) accepts anything 36 characters long; uuid does not."""
    command.upgrade(_alembic_config(), "head")

    types = asyncio.run(_column_types(migration_url))
    wrong = {k: types.get(k) for k in _UUID_COLUMNS if types.get(k) != ("uuid", None)}

    assert not wrong, f"still not uuid: {wrong}"


def test_the_downgrade_puts_the_identifier_columns_back_to_varchar(migration_url):
    """The cast is reversible: uuid renders as its canonical 36-character text,
    at least for the values Waggle wrote (::uuid also accepts braced, uppercase
    and dash-less input, which the round trip normalises).

    Explicit target, not "-1": this test is about the native-uuid revision,
    and a relative step means a different revision as soon as one lands on
    top of it (see cfd9907438fe).
    """
    cfg = _alembic_config()
    command.upgrade(cfg, "head")
    command.downgrade(cfg, _BEFORE_UUID)

    types = asyncio.run(_column_types(migration_url))
    wrong = {k: types.get(k) for k in _UUID_COLUMNS if types.get(k) != ("character varying", 36)}

    assert not wrong, f"not back to varchar(36): {wrong}"


def _declared_check_names() -> set[str]:
    """Every named CHECK the models declare, derived rather than retyped.

    A hand-written list is only as good as the memory of whoever adds the next
    enum column: convert one more column and a retyped list keeps passing while
    nothing enforces the new constraint. Derived, a new `enum_column()` is
    demanded here the moment it exists.
    """
    return {
        ck.name
        for table in Base.metadata.tables.values()
        for ck in table.constraints
        if isinstance(ck, sa.CheckConstraint) and isinstance(ck.name, str)
    }


# The one CHECK that predates this revision, so the one the downgrade keeps.
_PRE_EXISTING_CHECK = "ck_outgoing_sendable_has_route"


def _enum_revision_check_names() -> set[str]:
    return _declared_check_names() - {_PRE_EXISTING_CHECK}


async def _check_constraint_defs(url: str) -> dict[str, str]:
    engine = _migration_engine(url)
    try:
        async with engine.connect() as conn:
            rows = await conn.execute(
                text(
                    "SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint "
                    "WHERE contype = 'c' AND connamespace = current_schema()::regnamespace"
                )
            )
            return dict(rows.all())
    finally:
        await engine.dispose()


def test_the_migrated_schema_carries_every_enum_check_constraint(migration_url):
    """The value lists are enforced by the database, not only by the models.

    Thirteen of these come from `enum_column()`, which yields a *type-bound*
    CheckConstraint. Alembic filters exactly those out of its autogenerate
    comparison, so `test_migrated_schema_matches_the_models` above stays green
    with none of them in any revision - measured, not assumed. A catalog query
    is the only thing that sees the gap.
    """
    command.upgrade(_alembic_config(), "head")

    present = set(asyncio.run(_check_constraint_defs(migration_url)))

    # Named outright as well as derived: the pair the triage_rules revision has
    # to carry itself, and the reason that revision is hand-written.
    assert {"ck_triage_rules_scope", "ck_triage_rules_priority"} <= present

    missing = _declared_check_names() - present
    assert not missing, f"the migrated schema is missing check constraints: {sorted(missing)}"


def _values_in_constraintdef(condef: str) -> set[str]:
    """The literals Postgres renders inside a CHECK's value list.

    Written against what the catalog returns, not against what the revision
    says: Postgres normalises `x IN ('a', 'b')` to
    `((x)::text = ANY ((ARRAY['a'::character varying, ...])::text[]))`, and an
    integer list to `ANY (ARRAY[30, 90, ...])`. Values come back as strings in
    both cases so the two kinds compare the same way.

    A single-value list is rendered as a plain `= 'a'::text` with no ARRAY at
    all, so matching only on ARRAY would read a correct one-member constraint
    as empty and report it stale forever.
    """
    array = re.search(r"ARRAY\[([^\]]*)\]", condef)
    if array is not None:
        elements = array.group(1).split(",")
    else:
        single = re.search(r"=\s*('(?:[^']|'')*'|\d+)(?:::[a-z ]+)?\)", condef)
        if single is None:
            return set()
        elements = [single.group(1)]

    values = set()
    for element in elements:
        literal = re.sub(r"(::[a-z ]+)+$", "", element.strip()).strip()
        if literal.startswith("'") and literal.endswith("'"):
            literal = literal[1:-1].replace("''", "'")
        values.add(literal)
    return values


def _expected_check_values() -> dict[str, set[str]]:
    """Constraint name to the values the models say it should permit.

    Read off the Enum types and off RetentionDays, so widening an enum changes
    what this test demands without anyone editing the test.
    """
    expected = {
        column.type.name: {str(v) for v in column.type.enums}
        for table in Base.metadata.tables.values()
        for column in table.columns
        if isinstance(column.type, sa.Enum) and column.type.name
    }
    for column in ("retention_finished_posts_days", "retention_completed_cards_days"):
        expected[f"ck_settings_{column}"] = {str(d.value) for d in RetentionDays}
    return expected


def test_the_migrated_check_constraints_list_the_current_enum_values(migration_url):
    """Names are not enough: a constraint can exist and be stale.

    Adding a member to an existing enum is far likelier than adding a column,
    and it needs a revision of its own. Without this the model would accept
    `track='archive'` while the database rejected the INSERT against a CHECK
    still listing two values - a 500 on an ordinary user action.
    """
    command.upgrade(_alembic_config(), "head")

    defs = asyncio.run(_check_constraint_defs(migration_url))
    expected = _expected_check_values()
    assert expected, "nothing to compare: the models declare no enum-backed CHECK"

    stale = {
        name: (sorted(values), sorted(_values_in_constraintdef(defs.get(name, ""))))
        for name, values in expected.items()
        if _values_in_constraintdef(defs.get(name, "")) != values
    }

    assert not stale, f"the migrated CHECKs no longer match the enums (want, got): {stale}"


def test_the_downgrade_removes_every_enum_check_constraint(migration_url):
    """A revision that adds constraints it cannot drop is not reversible."""
    cfg = _alembic_config()
    command.upgrade(cfg, "head")
    command.downgrade(cfg, _TEXT_AND_JSON)

    present = set(asyncio.run(_check_constraint_defs(migration_url)))

    left_behind = _enum_revision_check_names() & present
    assert not left_behind, f"the downgrade left check constraints behind: {sorted(left_behind)}"
    assert _PRE_EXISTING_CHECK in present, "the downgrade must keep the constraint it did not add"


def test_the_migrated_check_rejects_a_value_outside_the_enum(migration_url):
    """The CHECK is the only guard on the write path: SQLAlchemy's Enum
    validates on read, and binds a raw out-of-set string without complaint."""
    cfg = _alembic_config()
    command.upgrade(cfg, "head")
    now = datetime(2026, 1, 1, tzinfo=UTC)
    users, accounts, cards, _outgoing = _seed_tables()

    async def exercise() -> bool:
        engine = _migration_engine(migration_url)
        try:
            async with engine.begin() as conn:
                await conn.execute(users.insert(), _user_row("u-a", now))
                await conn.execute(accounts.insert(), _account_row("a", now))
        finally:
            await engine.dispose()

        engine2 = _migration_engine(migration_url)
        try:
            async with engine2.begin() as conn:
                row = _card_row("card-bad", "u-a", "acc-a", now) | {"track": "rss"}
                try:
                    await conn.execute(cards.insert(), row)
                except sa.exc.IntegrityError:
                    return True
                return False
        finally:
            await engine2.dispose()

    assert asyncio.run(exercise()), "a track outside the enum must violate the migrated CHECK"


def test_a_row_outside_the_enum_aborts_the_upgrade(migration_url):
    """ADD CONSTRAINT fails on non-conforming rows, which aborts `_ensure_schema()`
    and thereby the boot. That is why docs/deployment.md carries a pre-deploy
    count. Postgres DDL is transactional, so alembic_version stays put."""
    cfg = _alembic_config()
    command.upgrade(cfg, _TEXT_AND_JSON)
    now = datetime(2026, 1, 1, tzinfo=UTC)
    users, accounts, cards, _outgoing = _seed_tables(plaintext_content=True)

    async def seed() -> None:
        engine = _migration_engine(migration_url)
        try:
            async with engine.begin() as conn:
                await conn.execute(users.insert(), _user_row("u-a", now))
                await conn.execute(accounts.insert(), _account_row("a", now))
                await conn.execute(
                    cards.insert(),
                    _card_row("card-bad", "u-a", "acc-a", now, plaintext_content=True)
                    | {"track": "rss"},
                )
        finally:
            await engine.dispose()

    asyncio.run(seed())

    with pytest.raises(sa.exc.IntegrityError, match="ck_cards_track"):
        command.upgrade(cfg, _ENUM_CHECKS)

    assert _alembic_version(migration_url) == _TEXT_AND_JSON
    present = set(asyncio.run(_check_constraint_defs(migration_url)))
    assert not (_enum_revision_check_names() & present)


def test_migrations_run_inside_the_configured_schema(migration_url):
    """Production runs in a non-public schema (ZAD supplies DATABASE_SCHEMA).
    If env.py ignores it, upgrade head builds tables the app cannot see."""
    command.upgrade(_alembic_config(), "head")

    async def _table_schema() -> str:
        engine = create_async_engine(migration_url)
        try:
            async with engine.connect() as conn:
                return (
                    await conn.execute(
                        text(
                            "SELECT table_schema FROM information_schema.tables "
                            "WHERE table_name = 'cards'"
                        )
                    )
                ).scalar_one()
        finally:
            await engine.dispose()

    schema = asyncio.run(_table_schema())
    assert schema != "public", "migrations landed in public, not the configured schema"


def _column_type(migration_url: str, table: str, column: str) -> str:
    async def _check() -> str:
        engine = _migration_engine(migration_url)
        try:
            async with engine.connect() as conn:
                return (
                    await conn.execute(
                        text(
                            "SELECT data_type FROM information_schema.columns "
                            "WHERE table_schema = current_schema() "
                            "AND table_name = :table AND column_name = :column"
                        ),
                        {"table": table, "column": column},
                    )
                ).scalar_one()
        finally:
            await engine.dispose()

    return asyncio.run(_check())


def _alembic_version(migration_url: str) -> str:
    async def _check() -> str:
        engine = _migration_engine(migration_url)
        try:
            async with engine.connect() as conn:
                return (
                    await conn.execute(text("SELECT version_num FROM alembic_version"))
                ).scalar_one()
        finally:
            await engine.dispose()

    return asyncio.run(_check())


def test_content_columns_are_bytea(migration_url):
    """The three content columns hold Fernet ciphertext at rest."""
    command.upgrade(_alembic_config(), "head")
    assert _column_type(migration_url, "cards", "source_data") == "bytea"
    assert _column_type(migration_url, "cards", "notes") == "bytea"
    assert _column_type(migration_url, "outgoing_posts", "content") == "bytea"


def test_at_rest_encryption_converts_existing_rows(migration_url):
    """Upgrading through the at-rest revision encrypts what is already there:
    the stored bytes carry no plaintext, and the app's own keys read them back.

    Explicit target, not "head": the next revision strips the very message
    this one is asserted to have encrypted.
    """
    from waggle.crypto import CARD_CONTENT_DOMAIN, OUTGOING_CONTENT_DOMAIN, fernet_for_domain

    command.upgrade(_alembic_config(), _BEFORE_AT_REST)

    now = datetime.now(UTC)

    async def _seed() -> None:
        engine = _migration_engine(migration_url)
        try:
            async with engine.begin() as conn:
                users, accounts, cards, outgoing = _seed_tables(plaintext_content=True)
                await conn.execute(sa.insert(users).values(_user_row("u-enc", now)))
                await conn.execute(sa.insert(accounts).values(_account_row("enc", now)))
                card = _card_row("card-enc", "u-enc", "acc-enc", now, plaintext_content=True)
                card["source_data"] = {"message": "zeer geheim bericht"}
                card["notes"] = "privénotitie"
                await conn.execute(sa.insert(cards).values(card))
                post = _post_row(
                    "post-enc", "u-enc", "card-enc", "acc-enc", now, plaintext_content=True
                )
                post["content"] = "concept met inhoud"
                await conn.execute(sa.insert(outgoing).values(post))
        finally:
            await engine.dispose()

    asyncio.run(_seed())
    command.upgrade(_alembic_config(), _AT_REST)

    async def _read_raw() -> tuple[bytes, bytes, bytes]:
        engine = _migration_engine(migration_url)
        try:
            async with engine.connect() as conn:
                sd, notes = (await conn.execute(text("SELECT source_data, notes FROM cards"))).one()
                content = (
                    await conn.execute(text("SELECT content FROM outgoing_posts"))
                ).scalar_one()
                return bytes(sd), bytes(notes), bytes(content)
        finally:
            await engine.dispose()

    sd, notes, content = asyncio.run(_read_raw())
    for blob, marker in ((sd, b"geheim"), (notes, b"priv"), (content, b"inhoud")):
        assert marker not in blob

    secret = os.environ["WAGGLE_SECRET_KEY"]
    card_f = fernet_for_domain(CARD_CONTENT_DOMAIN, secret)
    out_f = fernet_for_domain(OUTGOING_CONTENT_DOMAIN, secret)
    assert json.loads(card_f.decrypt(sd)) == {"message": "zeer geheim bericht"}
    assert card_f.decrypt(notes).decode() == "privénotitie"
    assert out_f.decrypt(content).decode() == "concept met inhoud"


def test_the_refs_only_revision_strips_content_and_keeps_the_refs(migration_url):
    """cards.source_data is decrypted, filtered and re-encrypted in place.

    Both sides of the upgrade are ciphertext, so nothing but a decrypt shows
    whether the filter ran at all. The stripped content is unrecoverable by
    design - a revision that drops a ref key instead would be too, which is
    why the surviving values are asserted and not only the surviving keys.

    Explicit target, not "head": this test is about this revision.
    """
    from waggle.crypto import CARD_CONTENT_DOMAIN, fernet_for_domain

    cfg = _alembic_config()
    command.upgrade(cfg, _AT_REST)

    now = datetime.now(UTC)
    refs = {
        "post_id": "p-refs",
        "channel_id": "c-1",
        "channel_name": "dev",
        "permalink": "https://mm.example/team/pl/p-refs",
        "thread_root_id": "root-1",
        "auto_done_reason": "externally_unsaved",
    }
    content = {
        "channel_display_name": "Dev",
        "channel_type": "O",
        "team_name": "team",
        "author_id": "u-1",
        "author_username": "sam",
        "author_display_name": "Sam",
        "author_avatar_version": 17,
        "message": "zeer geheim bericht",
        "posted_at": "2026-01-01T00:00:00+00:00",
        "reply_count": 3,
        "update_at_ms": 1_700_000_000_000,
        "attachments": [{"id": "f1", "name": "a.png"}],
    }

    async def _seed() -> None:
        engine = _migration_engine(migration_url)
        try:
            async with engine.begin() as conn:
                users, accounts, cards, _outgoing = _seed_tables()
                await conn.execute(sa.insert(users).values(_user_row("u-refs", now)))
                await conn.execute(sa.insert(accounts).values(_account_row("refs", now)))
                card = _card_row("card-refs", "u-refs", "acc-refs", now)
                card["source_data"] = _enc_card_json(refs | content)
                card["notes"] = _enc_card_text("mijn notitie blijft")
                await conn.execute(sa.insert(cards).values(card))
        finally:
            await engine.dispose()

    asyncio.run(_seed())
    command.upgrade(cfg, _REFS_ONLY)

    async def _read_raw() -> tuple[bytes, bytes]:
        engine = _migration_engine(migration_url)
        try:
            async with engine.connect() as conn:
                sd, notes = (await conn.execute(text("SELECT source_data, notes FROM cards"))).one()
                return bytes(sd), bytes(notes)
        finally:
            await engine.dispose()

    sd, notes = asyncio.run(_read_raw())
    fernet = fernet_for_domain(CARD_CONTENT_DOMAIN, os.environ["WAGGLE_SECRET_KEY"])

    assert json.loads(fernet.decrypt(sd)) == refs
    assert fernet.decrypt(notes).decode() == "mijn notitie blijft", "notes are not touched"


def test_cleanup_undo_state_is_json(migration_url):
    """It held json.dumps output in a varchar column, so every reader had to
    remember to parse it and every writer to serialise it. Now the database
    knows it holds JSON."""
    command.upgrade(_alembic_config(), "head")
    assert _column_type(migration_url, "cards", "cleanup_undo_state") == "json"


def _seed_one_card(migration_url: str, undo_state: str | None) -> None:
    # Callers pin revisions below the at-rest encryption, so content columns
    # are still plain json/varchar here.
    users, accounts, cards, _outgoing = _seed_tables(plaintext_content=True)
    now = datetime(2026, 1, 1, tzinfo=UTC)

    async def _seed() -> None:
        engine = _migration_engine(migration_url)
        try:
            async with engine.begin() as conn:
                await conn.execute(users.insert(), _user_row("u-a", now))
                await conn.execute(accounts.insert(), _account_row("a", now))
                await conn.execute(
                    cards.insert(),
                    _card_row("card-a", "u-a", "acc-a", now, plaintext_content=True),
                )
                if undo_state is not None:
                    await conn.execute(
                        text("UPDATE cards SET cleanup_undo_state = :s WHERE id = :id"),
                        {"s": undo_state, "id": _id("card-a")},
                    )
        finally:
            await engine.dispose()

    asyncio.run(_seed())


def _undo_state_text(migration_url: str) -> str:
    async def _read() -> str:
        engine = _migration_engine(migration_url)
        try:
            async with engine.connect() as conn:
                return (
                    await conn.execute(
                        text("SELECT cleanup_undo_state::text FROM cards WHERE id = :id"),
                        {"id": _id("card-a")},
                    )
                ).scalar_one()
        finally:
            await engine.dispose()

    return asyncio.run(_read())


def test_the_undo_state_round_trips_through_the_downgrade(migration_url):
    """json preserves the document as written, so the varchar the downgrade
    restores holds the exact bytes the upgrade found - whitespace, key order
    and duplicate keys included."""
    cfg = _alembic_config()
    command.upgrade(cfg, _BEFORE_TEXT_AND_JSON)
    stored = '{"z": 1, "a":2,  "a" : 3, "track":"inbox"}'
    _seed_one_card(migration_url, stored)

    command.upgrade(cfg, _TEXT_AND_JSON)
    assert _column_type(migration_url, "cards", "cleanup_undo_state") == "json"
    assert _undo_state_text(migration_url) == stored

    command.downgrade(cfg, _BEFORE_TEXT_AND_JSON)
    assert _column_type(migration_url, "cards", "cleanup_undo_state") == "character varying"
    assert _column_type(migration_url, "cards", "notes") == "character varying"
    assert _column_type(migration_url, "outgoing_posts", "content") == "character varying"
    assert _undo_state_text(migration_url) == stored

    command.upgrade(cfg, _TEXT_AND_JSON)
    assert _undo_state_text(migration_url) == stored


def test_invalid_json_in_cleanup_undo_state_aborts_the_migration(migration_url):
    """The column was never constrained to hold valid JSON: it was a varchar
    that happened to receive json.dumps output. A row that is not valid JSON
    must abort the cast rather than be silently skipped - a skipped row would
    leave a card the application cannot read afterwards. Postgres DDL is
    transactional, so the failed cast must leave the schema (and
    alembic_version) untouched."""
    cfg = _alembic_config()
    command.upgrade(cfg, _BEFORE_TEXT_AND_JSON)
    _seed_one_card(migration_url, "not json")

    with pytest.raises(Exception, match="invalid input syntax for type json"):
        command.upgrade(cfg, _TEXT_AND_JSON)

    assert _alembic_version(migration_url) == _BEFORE_TEXT_AND_JSON
    assert _column_type(migration_url, "cards", "cleanup_undo_state") == "character varying"
