"""Round-trip test for enum_column: the column must store the value, not the name.

This is the one failure mode in the enum migration that can silently corrupt
data - a forgotten values_callable persists the member NAME ('MATTERMOST')
instead of its value ('mattermost'). Covers `track` and `cleanup_status`,
the two columns actually built with enum_column(); `source` is a plain
String column (see card.py) with no values_callable to protect.
"""

import pytest
from sqlalchemy import text

from waggle.models.card import Card, CardCleanupStatus, CardSource, CardTrack


@pytest.mark.parametrize(
    ("column", "member", "expected"),
    [
        ("track", CardTrack.READING_LIST, "reading_list"),
        ("cleanup_status", CardCleanupStatus.NOT_APPLICABLE, "not_applicable"),
    ],
)
async def test_card_enum_columns_store_the_value_not_the_name(
    session, user_id, column, member, expected
):
    card = Card(user_id=user_id, source=CardSource.MATTERMOST, source_id="x1")
    setattr(card, column, member)
    session.add(card)
    await session.flush()

    raw = await session.execute(
        text(f"SELECT {column} FROM cards WHERE id = :id"),  # noqa: S608
        {"id": card.id},
    )
    assert raw.scalar() == expected
