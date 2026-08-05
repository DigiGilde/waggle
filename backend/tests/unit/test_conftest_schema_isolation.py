"""The test suite must run inside its own non-public schema, like production."""

from sqlalchemy import text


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
