"""Round-trip test for enum_column: the column must store the value, not the name.

This is the one failure mode in the enum migration that can silently corrupt
data - a forgotten values_callable persists the member NAME ('MATTERMOST')
instead of its value ('mattermost'). Covers `track` and `cleanup_status`,
the two columns actually built with enum_column(); `source` is a plain
String column (see card.py) with no values_callable to protect.

`connected_accounts.provider` is deliberately not covered: it is a plain
String column too (see account.py), so there is no name-versus-value
indirection to prove. Same reason `sync_logs.provider` has no case below.
"""

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from waggle.models.account import AccountStatus, ConnectedAccount
from waggle.models.audit_event import AuditEvent, AuditEventType
from waggle.models.card import Card, CardCleanupStatus, CardSource, CardTrack
from waggle.models.outgoing_post import CancellationReason, ChannelType, OutgoingPost, OutgoingState
from waggle.models.settings import SettingsRow, Theme
from waggle.models.sync_log import SyncJobType, SyncLog, SyncStatus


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


@pytest.mark.parametrize(
    ("column", "member", "expected"),
    [
        ("job_type", SyncJobType.UNSAVE_RETRY, "unsave_retry"),
        ("status", SyncStatus.ERROR, "error"),
    ],
)
async def test_sync_log_enum_columns_store_the_value_not_the_name(
    session, user_id, column, member, expected
):
    entry = SyncLog(user_id=user_id, provider="mattermost", job_type=SyncJobType.SYNC_POLL)
    setattr(entry, column, member)
    session.add(entry)
    await session.flush()

    raw = await session.execute(
        text(f"SELECT {column} FROM sync_logs WHERE id = :id"),  # noqa: S608
        {"id": entry.id},
    )
    assert raw.scalar() == expected


async def test_settings_theme_stores_the_value_not_the_name(session, user_id):
    row = SettingsRow(user_id=user_id, theme=Theme.DARK)
    session.add(row)
    await session.flush()

    raw = await session.execute(
        text("SELECT theme FROM settings WHERE user_id = :id"),
        {"id": row.user_id},
    )
    assert raw.scalar() == "dark"


async def test_audit_event_type_stores_the_value_not_the_name(session, user_id):
    event = AuditEvent(user_id=user_id, event_type=AuditEventType.DATA_EXPORT)
    session.add(event)
    await session.flush()

    raw = await session.execute(
        text("SELECT event_type FROM audit_events WHERE id = :id"),
        {"id": event.id},
    )
    assert raw.scalar() == "data_export"


async def test_retention_days_allows_null(session, user_id):
    """NULL means "do not clean up this category", and a CHECK that evaluates to
    NULL counts as satisfied."""
    row = SettingsRow(user_id=user_id)
    session.add(row)
    await session.flush()

    # Assigning None on the constructor would be overwritten by the column
    # default of 90; switching cleanup off is an update, as it is in the API.
    row.retention_finished_posts_days = None
    row.retention_completed_cards_days = None
    await session.flush()

    raw = await session.execute(
        text("SELECT retention_finished_posts_days FROM settings WHERE user_id = :id"),
        {"id": row.user_id},
    )
    assert raw.scalar() is None


@pytest.mark.parametrize(
    "column",
    ["retention_finished_posts_days", "retention_completed_cards_days"],
)
async def test_retention_days_rejects_a_value_outside_the_set(session, user_id, column):
    row = SettingsRow(user_id=user_id, **{column: 45})
    session.add(row)

    with pytest.raises(IntegrityError):
        await session.flush()
