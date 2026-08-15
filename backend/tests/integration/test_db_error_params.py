"""A database error must not stringify with the bound values.

sync_runner and the background loops log str(exc) for DB failures; without
hide_parameters that string carries every bound column, including the full
message snapshot of the row being written.
"""

import uuid

import pytest
from sqlalchemy.exc import IntegrityError

from waggle.models import Card

MARKER = "PARAM-MARKER-5501"


async def test_db_error_text_hides_bound_values(session) -> None:
    session.add(
        Card(
            user_id=uuid.uuid4(),  # no such user: FK violation on flush
            source="mattermost",
            source_id=MARKER,
            source_data={"message": MARKER},
        )
    )
    with pytest.raises(IntegrityError) as excinfo:
        await session.flush()
    assert MARKER not in str(excinfo.value)
