"""Round-trip test for enum_column: the column must store the value, not the name.

This is the one failure mode in the enum migration that can silently corrupt
data - a forgotten values_callable persists the member NAME ('MATTERMOST')
instead of its value ('mattermost'). Covers `track` and `cleanup_status`,
the two columns actually built with enum_column(); `source` is a plain
String column (see card.py) with no values_callable to protect.

`connected_accounts.provider` is deliberately not covered: it is a plain
String column too (see account.py), so there is no name-versus-value
indirection to prove.
"""

import pytest
from sqlalchemy import text

from waggle.models.account import AccountStatus, ConnectedAccount
from waggle.models.card import Card, CardCleanupStatus, CardSource, CardTrack
from waggle.models.outgoing_post import CancellationReason, ChannelType, OutgoingPost, OutgoingState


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


@pytest.mark.parametrize(
    ("column", "member", "expected"),
    [
        ("state", OutgoingState.SCHEDULED, "scheduled"),
        ("cancellation_reason", CancellationReason.USER, "cancelled_by_user"),
        ("channel_type", ChannelType.OPEN, "O"),
    ],
)
async def test_outgoing_post_enum_columns_store_the_value_not_the_name(
    session, user_id, column, member, expected
):
    card = Card(user_id=user_id, source=CardSource.MATTERMOST, source_id="x2")
    session.add(card)
    await session.flush()

    op = OutgoingPost(user_id=user_id, card_id=card.id)
    setattr(op, column, member)
    session.add(op)
    await session.flush()

    raw = await session.execute(
        text(f"SELECT {column} FROM outgoing_posts WHERE id = :id"),  # noqa: S608
        {"id": op.id},
    )
    assert raw.scalar() == expected


async def test_connected_account_status_stores_the_value_not_the_name(session, user_id):
    account = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url="https://mm.example",
        token_encrypted=b"ciphertext",
        status=AccountStatus.EXPIRED,
    )
    session.add(account)
    await session.flush()

    raw = await session.execute(
        text("SELECT status FROM connected_accounts WHERE id = :id"),
        {"id": account.id},
    )
    assert raw.scalar() == "expired"
