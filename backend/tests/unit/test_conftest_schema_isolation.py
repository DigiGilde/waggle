"""The test suite must run inside its own non-public schema, like production."""

import re
from pathlib import Path

from sqlalchemy import text

from tests.conftest import schema_name_for
from tests.conftest import test_schema_name as current_schema_name

# Postgres truncates an identifier past this, which would turn two distinct
# checkouts back into one schema.
MAX_IDENTIFIER_BYTES = 63


def test_two_checkouts_with_the_same_directory_name_get_different_schemas():
    a = schema_name_for(Path("/home/dev/waggle"), "gw0")
    b = schema_name_for(Path("/home/dev/worktrees/waggle"), "gw0")
    assert a != b


def test_the_same_checkout_and_worker_always_get_the_same_schema():
    root = Path("/home/dev/waggle")
    assert schema_name_for(root, "gw3") == schema_name_for(root, "gw3")


def test_workers_within_one_checkout_stay_isolated():
    root = Path("/home/dev/waggle")
    assert schema_name_for(root, "gw0") != schema_name_for(root, "gw1")


def test_the_name_is_a_legal_identifier_even_for_a_hostile_directory_name():
    for directory in ("Waggle - PR #284 (Robbert's)", "x" * 80, "...."):
        name = schema_name_for(Path("/home/dev") / directory, "gw11")
        assert re.fullmatch(r"[a-z][a-z0-9_]*", name), name
        assert len(name.encode()) <= MAX_IDENTIFIER_BYTES, name


def test_this_process_uses_a_schema_derived_from_this_checkout():
    root = Path(__file__).resolve().parents[3]  # backend/tests/unit/<this file>
    # The worker half varies with -n auto; the checkout half must not.
    assert current_schema_name().startswith(schema_name_for(root, ""))


async def test_session_runs_in_a_worker_owned_schema(session):
    current = (await session.execute(text("SELECT current_schema()"))).scalar_one()
    assert current.startswith("test_"), f"expected a test_* schema, got {current!r}"


async def test_tables_live_in_that_schema_not_in_public(session):
    # information_schema.tables spans every schema the role can see, so under
    # -n auto every worker's own "cards" table shows up; scope to this
    # session's current_schema() to check the one that matters.
    row = (
        await session.execute(
            text(
                "SELECT table_schema FROM information_schema.tables "
                "WHERE table_name = 'cards' AND table_schema = current_schema()"
            )
        )
    ).scalar_one()
    assert row.startswith("test_")


async def test_dialect_is_postgres(session):
    assert session.get_bind().dialect.name == "postgresql"
