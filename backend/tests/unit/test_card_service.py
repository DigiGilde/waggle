"""Unit tests for waggle.services.card_service.

Targets every branch of list_cards, list_reading_list, get_card, patch_card,
cancel_cleanup, retry_cleanup, update_notes, mark_viewed and
renumber_column_if_needed.
"""

from __future__ import annotations

import json
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from waggle.models import Card
from waggle.models.base import utcnow
from waggle.services import card_service


async def _add_card(
    session: AsyncSession,
    user_id: str,
    *,
    source_id: str,
    **overrides,
) -> Card:
    """Insert and flush a Card row. Returns the persisted instance."""
    defaults: dict = {
        "user_id": user_id,
        "source": "mattermost",
        "source_id": source_id,
        "track": "inbox",
        "position": 100,
        "source_data": {},
    }
    defaults.update(overrides)
    card = Card(**defaults)
    session.add(card)
    await session.flush()
    return card


# ---------------------------------------------------------------------------
# list_cards stage filtering
# ---------------------------------------------------------------------------


async def test_list_cards_default_returns_active_plus_recent_done(
    session: AsyncSession, user_id: str
) -> None:
    now = utcnow()
    await _add_card(session, user_id, source_id="active-1")
    await _add_card(
        session,
        user_id,
        source_id="done-1",
        completed_at=now,
    )
    await _add_card(
        session,
        user_id,
        source_id="reading",
        track="reading_list",
    )
    items, total, has_more = await card_service.list_cards(session, user_id)
    ids = {c.source_id for c in items}
    assert "active-1" in ids
    assert "done-1" in ids
    assert "reading" not in ids
    assert total == 2
    assert has_more is False


async def test_list_cards_default_signals_has_more_when_done_over_50(
    session: AsyncSession, user_id: str
) -> None:
    """The default board view caps completed at 50; >50 -> has_more True."""
    now = utcnow()
    for i in range(51):
        await _add_card(
            session,
            user_id,
            source_id=f"done-{i}",
            completed_at=now - timedelta(seconds=i),
        )
    items, total, has_more = await card_service.list_cards(session, user_id)
    assert total == 51
    assert has_more is True
    assert len(items) == 50  # only top 50 returned


async def test_list_cards_voltooid_paginates_with_offset_and_limit(
    session: AsyncSession, user_id: str
) -> None:
    now = utcnow()
    for i in range(5):
        await _add_card(
            session,
            user_id,
            source_id=f"v-{i}",
            completed_at=now - timedelta(seconds=i),
        )
    items, total, has_more = await card_service.list_cards(
        session, user_id, stage="voltooid", limit=2, offset=0
    )
    assert total == 5
    assert len(items) == 2
    assert has_more is True

    # Fetch last page.
    items2, total2, has_more2 = await card_service.list_cards(
        session, user_id, stage="voltooid", limit=2, offset=4
    )
    assert total2 == 5
    assert len(items2) == 1
    assert has_more2 is False


async def test_list_cards_voltooid_default_limit_is_50(session: AsyncSession, user_id: str) -> None:
    """When limit is None, the voltooid branch falls back to 50."""
    now = utcnow()
    for i in range(3):
        await _add_card(
            session, user_id, source_id=f"d-{i}", completed_at=now - timedelta(seconds=i)
        )
    items, total, has_more = await card_service.list_cards(session, user_id, stage="voltooid")
    assert total == 3
    assert len(items) == 3
    assert has_more is False


async def test_list_cards_doe_nu_only_started_inbox(session: AsyncSession, user_id: str) -> None:
    now = utcnow()
    await _add_card(session, user_id, source_id="started", started_at=now)
    await _add_card(session, user_id, source_id="not-started")
    await _add_card(session, user_id, source_id="done", started_at=now, completed_at=now)
    items, total, has_more = await card_service.list_cards(session, user_id, stage="doe-nu")
    assert {c.source_id for c in items} == {"started"}
    assert total == 1
    assert has_more is False


async def test_list_cards_backlog_viewed_but_not_started(
    session: AsyncSession, user_id: str
) -> None:
    now = utcnow()
    await _add_card(session, user_id, source_id="backlog-1", viewed_at=now)
    await _add_card(session, user_id, source_id="nieuw-1")  # not viewed
    await _add_card(session, user_id, source_id="started-1", viewed_at=now, started_at=now)
    items, total, has_more = await card_service.list_cards(session, user_id, stage="backlog")
    assert {c.source_id for c in items} == {"backlog-1"}
    assert total == 1
    assert has_more is False


async def test_list_cards_nieuw_unviewed_unstarted(session: AsyncSession, user_id: str) -> None:
    now = utcnow()
    await _add_card(session, user_id, source_id="nieuw-1")
    await _add_card(session, user_id, source_id="viewed", viewed_at=now)
    items, total, has_more = await card_service.list_cards(session, user_id, stage="nieuw")
    assert {c.source_id for c in items} == {"nieuw-1"}
    assert total == 1
    assert has_more is False


async def test_list_cards_filters_legacy_github_rows(session: AsyncSession, user_id: str) -> None:
    """source != 'mattermost' rows must be filtered out."""
    await _add_card(session, user_id, source_id="mm", source="mattermost")
    await _add_card(session, user_id, source_id="gh", source="github")
    items, total, _ = await card_service.list_cards(session, user_id)
    assert {c.source_id for c in items} == {"mm"}
    assert total == 1


async def _seed_extra_user(session: AsyncSession, sub: str = "other-sub") -> str:
    """Insert an additional User row and return its id."""
    from waggle.models import User

    user = User(oidc_sub=sub, email=f"{sub}@example.com")
    session.add(user)
    await session.flush()
    return user.id


async def test_list_cards_user_isolation(session: AsyncSession, user_id: str) -> None:
    """Cards from another user must never be returned."""
    other_user_id = await _seed_extra_user(session, "other-1")
    await _add_card(session, user_id, source_id="mine")
    await _add_card(session, other_user_id, source_id="theirs")
    items, total, _ = await card_service.list_cards(session, user_id)
    assert {c.source_id for c in items} == {"mine"}
    assert total == 1


# ---------------------------------------------------------------------------
# list_reading_list filters
# ---------------------------------------------------------------------------


async def test_list_reading_list_all_returns_both(session: AsyncSession, user_id: str) -> None:
    now = utcnow()
    await _add_card(session, user_id, source_id="r1", track="reading_list")
    await _add_card(session, user_id, source_id="r2", track="reading_list", completed_at=now)
    items = await card_service.list_reading_list(session, user_id, "all")
    assert {c.source_id for c in items} == {"r1", "r2"}


async def test_list_reading_list_unread(session: AsyncSession, user_id: str) -> None:
    now = utcnow()
    await _add_card(session, user_id, source_id="unread", track="reading_list")
    await _add_card(session, user_id, source_id="read", track="reading_list", completed_at=now)
    items = await card_service.list_reading_list(session, user_id, "unread")
    assert [c.source_id for c in items] == ["unread"]


async def test_list_reading_list_read(session: AsyncSession, user_id: str) -> None:
    now = utcnow()
    await _add_card(session, user_id, source_id="unread", track="reading_list")
    await _add_card(session, user_id, source_id="read", track="reading_list", completed_at=now)
    items = await card_service.list_reading_list(session, user_id, "read")
    assert [c.source_id for c in items] == ["read"]


async def test_list_reading_list_filters_legacy_source(session: AsyncSession, user_id: str) -> None:
    await _add_card(session, user_id, source_id="mm", track="reading_list")
    await _add_card(session, user_id, source_id="gh", track="reading_list", source="github")
    items = await card_service.list_reading_list(session, user_id, "all")
    assert {c.source_id for c in items} == {"mm"}


# ---------------------------------------------------------------------------
# get_card
# ---------------------------------------------------------------------------


async def test_get_card_returns_card(session: AsyncSession, user_id: str) -> None:
    card = await _add_card(session, user_id, source_id="x")
    fetched = await card_service.get_card(session, user_id, card.id)
    assert fetched is not None
    assert fetched.id == card.id


async def test_get_card_unknown_returns_none(session: AsyncSession, user_id: str) -> None:
    assert await card_service.get_card(session, user_id, uuid.uuid4()) is None


async def test_get_card_cross_user_returns_none(session: AsyncSession, user_id: str) -> None:
    other_user_id = await _seed_extra_user(session, "other-2")
    card = await _add_card(session, other_user_id, source_id="theirs")
    assert await card_service.get_card(session, user_id, card.id) is None


# ---------------------------------------------------------------------------
# patch_card
# ---------------------------------------------------------------------------


async def test_patch_card_unknown_returns_none(session: AsyncSession, user_id: str) -> None:
    assert await card_service.patch_card(session, user_id, uuid.uuid4(), new_track="inbox") is None


async def test_patch_card_track_and_position(session: AsyncSession, user_id: str) -> None:
    card = await _add_card(session, user_id, source_id="p1")
    updated = await card_service.patch_card(
        session, user_id, card.id, new_track="inbox", new_position=500
    )
    assert updated is not None
    assert updated.position == 500


async def test_patch_card_started_at_set_and_clear(session: AsyncSession, user_id: str) -> None:
    card = await _add_card(session, user_id, source_id="p2")
    now = utcnow()
    await card_service.patch_card(
        session, user_id, card.id, started_at_set=True, new_started_at=now
    )
    assert card.started_at is not None
    await card_service.patch_card(
        session, user_id, card.id, started_at_set=True, new_started_at=None
    )
    assert card.started_at is None


async def test_patch_card_viewed_at_set_and_clear(session: AsyncSession, user_id: str) -> None:
    """Clearing viewed_at via patch resets the card to the Nieuw stage."""
    card = await _add_card(session, user_id, source_id="p-viewed", viewed_at=utcnow())
    assert card.viewed_at is not None
    await card_service.patch_card(session, user_id, card.id, viewed_at_set=True, new_viewed_at=None)
    assert card.viewed_at is None


async def test_patch_card_inbox_complete_queues_cleanup(
    session: AsyncSession, user_id: str
) -> None:
    card = await _add_card(
        session,
        user_id,
        source_id="p3",
        source="mattermost",
        track="inbox",
        started_at=utcnow(),
    )
    now = utcnow()
    updated = await card_service.patch_card(
        session,
        user_id,
        card.id,
        completed_at_set=True,
        new_completed_at=now,
    )
    assert updated is not None
    assert updated.cleanup_status == "pending"
    assert updated.cleanup_scheduled_at is not None
    snap = json.loads(updated.cleanup_undo_state)
    assert snap["track"] == "inbox"
    assert snap["started_at"] is not None
    # Bubble cleared on completion.
    assert updated.bubble_up_at is None


async def test_patch_card_reading_list_mark_read_queues_cleanup(
    session: AsyncSession, user_id: str
) -> None:
    card = await _add_card(
        session,
        user_id,
        source_id="rl-1",
        source="mattermost",
        track="reading_list",
    )
    now = utcnow()
    updated = await card_service.patch_card(
        session,
        user_id,
        card.id,
        completed_at_set=True,
        new_completed_at=now,
    )
    assert updated.cleanup_status == "pending"
    snap = json.loads(updated.cleanup_undo_state)
    assert snap.get("was_reading_list_unread") is True


async def test_patch_card_track_to_reading_list_clears_started_and_bubble(
    session: AsyncSession, user_id: str
) -> None:
    card = await _add_card(
        session,
        user_id,
        source_id="rl-2",
        track="inbox",
        started_at=utcnow(),
        bubble_up_at=utcnow() + timedelta(hours=1),
    )
    updated = await card_service.patch_card(session, user_id, card.id, new_track="reading_list")
    assert updated.track == "reading_list"
    assert updated.started_at is None
    assert updated.bubble_up_at is None


async def test_patch_card_track_back_to_inbox_clears_completed_and_cleanup(
    session: AsyncSession, user_id: str
) -> None:
    card = await _add_card(
        session,
        user_id,
        source_id="back-1",
        track="reading_list",
        completed_at=utcnow(),
        cleanup_status="pending",
        cleanup_scheduled_at=utcnow() + timedelta(seconds=10),
        cleanup_attempts=2,
        cleanup_last_error="fail",
        cleanup_last_attempt_at=utcnow(),
        source_data={"auto_done_reason": "channel-archived"},
    )
    updated = await card_service.patch_card(session, user_id, card.id, new_track="inbox")
    assert updated.track == "inbox"
    assert updated.completed_at is None
    assert updated.cleanup_status == "not_applicable"
    assert updated.cleanup_attempts == 0
    assert updated.cleanup_last_error is None
    assert updated.cleanup_last_attempt_at is None
    assert updated.cleanup_scheduled_at is None
    assert "auto_done_reason" not in updated.source_data


async def test_patch_card_track_back_to_inbox_no_auto_done_reason_no_data_change(
    session: AsyncSession, user_id: str
) -> None:
    """If source_data has no auto_done_reason key, source_data is left untouched."""
    card = await _add_card(
        session,
        user_id,
        source_id="back-2",
        track="reading_list",
        completed_at=utcnow(),
        source_data={"channel_id": "chan-1"},
    )
    updated = await card_service.patch_card(session, user_id, card.id, new_track="inbox")
    assert updated.source_data == {"channel_id": "chan-1"}


async def test_patch_card_track_back_to_inbox_with_no_pending_cleanup(
    session: AsyncSession, user_id: str
) -> None:
    """The 'cleanup_status == pending' guard is skipped when status is not pending."""
    card = await _add_card(
        session,
        user_id,
        source_id="back-3",
        track="reading_list",
        completed_at=utcnow(),
        cleanup_status="not_applicable",
    )
    updated = await card_service.patch_card(session, user_id, card.id, new_track="inbox")
    assert updated.cleanup_status == "not_applicable"


async def test_patch_card_unmark_completed_inbox_clears_cleanup(
    session: AsyncSession, user_id: str
) -> None:
    """Unmarking a completed inbox card removes auto_done_reason + pending cleanup."""
    card = await _add_card(
        session,
        user_id,
        source_id="unmark-1",
        track="inbox",
        completed_at=utcnow(),
        cleanup_status="pending",
        cleanup_scheduled_at=utcnow() + timedelta(seconds=10),
        cleanup_attempts=1,
        cleanup_last_error="boom",
        cleanup_last_attempt_at=utcnow(),
        source_data={"auto_done_reason": "channel-deleted", "channel_id": "c1"},
    )
    updated = await card_service.patch_card(
        session,
        user_id,
        card.id,
        completed_at_set=True,
        new_completed_at=None,
    )
    assert updated.completed_at is None
    assert "auto_done_reason" not in updated.source_data
    assert "channel_id" in updated.source_data
    assert updated.cleanup_scheduled_at is None
    assert updated.cleanup_status == "not_applicable"
    assert updated.cleanup_attempts == 0


async def test_patch_card_unmark_completed_no_auto_done_no_pending(
    session: AsyncSession, user_id: str
) -> None:
    """Branches where source_data has no auto_done_reason and status is already
    not_applicable are exercised via this row."""
    card = await _add_card(
        session,
        user_id,
        source_id="unmark-2",
        track="inbox",
        completed_at=utcnow(),
        cleanup_status="succeeded",
        source_data={"channel_id": "c1"},
    )
    updated = await card_service.patch_card(
        session,
        user_id,
        card.id,
        completed_at_set=True,
        new_completed_at=None,
    )
    assert updated.completed_at is None
    assert updated.source_data == {"channel_id": "c1"}
    # 'succeeded' is not 'pending' -> branch where reset is skipped.
    assert updated.cleanup_status == "succeeded"


async def test_patch_card_bubble_up_set_only(session: AsyncSession, user_id: str) -> None:
    card = await _add_card(session, user_id, source_id="b1")
    future = utcnow() + timedelta(hours=2)
    updated = await card_service.patch_card(
        session, user_id, card.id, bubble_up_at_set=True, new_bubble_up_at=future
    )
    assert updated.bubble_up_at is not None


async def test_patch_card_no_cleanup_for_non_mattermost_inbox_completion(
    session: AsyncSession, user_id: str
) -> None:
    """A non-mattermost row completing must NOT enter the cleanup queue."""
    card = await _add_card(session, user_id, source_id="gh-1", source="github", track="inbox")
    updated = await card_service.patch_card(
        session,
        user_id,
        card.id,
        completed_at_set=True,
        new_completed_at=utcnow(),
    )
    assert updated.cleanup_status == "not_applicable"
    assert updated.cleanup_scheduled_at is None


# ---------------------------------------------------------------------------
# cancel_cleanup
# ---------------------------------------------------------------------------


async def test_cancel_cleanup_unknown_card_returns_none(
    session: AsyncSession, user_id: str
) -> None:
    assert await card_service.cancel_cleanup(session, user_id, uuid.uuid4()) is None


async def test_cancel_cleanup_when_not_pending_returns_expired(
    session: AsyncSession, user_id: str
) -> None:
    card = await _add_card(
        session,
        user_id,
        source_id="cc-1",
        completed_at=utcnow(),
        cleanup_status="not_applicable",
    )
    result = await card_service.cancel_cleanup(session, user_id, card.id)
    assert result == "expired"


async def test_cancel_cleanup_window_expired_returns_expired(
    session: AsyncSession, user_id: str
) -> None:
    card = await _add_card(
        session,
        user_id,
        source_id="cc-2",
        completed_at=utcnow(),
        cleanup_status="pending",
        cleanup_scheduled_at=utcnow() - timedelta(seconds=1),
    )
    result = await card_service.cancel_cleanup(session, user_id, card.id)
    assert result == "expired"


async def test_cancel_cleanup_no_scheduled_at_returns_expired(
    session: AsyncSession, user_id: str
) -> None:
    card = await _add_card(
        session,
        user_id,
        source_id="cc-3",
        completed_at=utcnow(),
        cleanup_status="pending",
        cleanup_scheduled_at=None,
    )
    result = await card_service.cancel_cleanup(session, user_id, card.id)
    assert result == "expired"


async def test_cancel_cleanup_inbox_restores_track_and_started_at(
    session: AsyncSession, user_id: str
) -> None:
    started = datetime.now(UTC) - timedelta(minutes=5)
    snap = {"track": "inbox", "started_at": started.isoformat()}
    card = await _add_card(
        session,
        user_id,
        source_id="cc-4",
        track="inbox",
        completed_at=utcnow(),
        cleanup_status="pending",
        cleanup_scheduled_at=utcnow() + timedelta(seconds=10),
        cleanup_undo_state=json.dumps(snap),
    )
    result = await card_service.cancel_cleanup(session, user_id, card.id)
    assert isinstance(result, Card)
    assert result.completed_at is None
    assert result.started_at is not None
    assert result.cleanup_status == "not_applicable"
    assert result.cleanup_undo_state is None


async def test_cancel_cleanup_inbox_started_at_naive_iso_reattaches_utc(
    session: AsyncSession, user_id: str
) -> None:
    """A naive ISO 8601 string in the snapshot must round-trip with tzinfo=UTC."""
    # The whole point of this test is to feed a naive timestamp; tzinfo intentional.
    started = datetime(2026, 1, 2, 3, 4, 5)  # noqa: DTZ001
    snap = {"track": "inbox", "started_at": started.isoformat()}
    card = await _add_card(
        session,
        user_id,
        source_id="cc-5",
        track="inbox",
        completed_at=utcnow(),
        cleanup_status="pending",
        cleanup_scheduled_at=utcnow() + timedelta(seconds=10),
        cleanup_undo_state=json.dumps(snap),
    )
    result = await card_service.cancel_cleanup(session, user_id, card.id)
    assert isinstance(result, Card)
    assert result.started_at is not None
    assert result.started_at.tzinfo is not None


async def test_cancel_cleanup_inbox_invalid_started_iso_falls_back_to_none(
    session: AsyncSession, user_id: str
) -> None:
    snap = {"track": "inbox", "started_at": "not-an-iso-string"}
    card = await _add_card(
        session,
        user_id,
        source_id="cc-6",
        track="inbox",
        completed_at=utcnow(),
        cleanup_status="pending",
        cleanup_scheduled_at=utcnow() + timedelta(seconds=10),
        cleanup_undo_state=json.dumps(snap),
    )
    result = await card_service.cancel_cleanup(session, user_id, card.id)
    assert isinstance(result, Card)
    assert result.started_at is None


async def test_cancel_cleanup_no_undo_state_uses_defaults(
    session: AsyncSession, user_id: str
) -> None:
    """Empty cleanup_undo_state -> snap={} -> track defaults to 'inbox', started_at None."""
    card = await _add_card(
        session,
        user_id,
        source_id="cc-7",
        track="inbox",
        completed_at=utcnow(),
        cleanup_status="pending",
        cleanup_scheduled_at=utcnow() + timedelta(seconds=10),
        cleanup_undo_state=None,
    )
    result = await card_service.cancel_cleanup(session, user_id, card.id)
    assert isinstance(result, Card)
    assert result.track == "inbox"
    assert result.started_at is None


async def test_cancel_cleanup_corrupt_undo_state_uses_defaults(
    session: AsyncSession, user_id: str
) -> None:
    """Malformed JSON falls back to empty dict (json.JSONDecodeError swallowed)."""
    card = await _add_card(
        session,
        user_id,
        source_id="cc-8",
        track="inbox",
        completed_at=utcnow(),
        cleanup_status="pending",
        cleanup_scheduled_at=utcnow() + timedelta(seconds=10),
        cleanup_undo_state="{not json",
    )
    result = await card_service.cancel_cleanup(session, user_id, card.id)
    assert isinstance(result, Card)
    assert result.track == "inbox"


async def test_cancel_cleanup_started_at_empty_string_branch(
    session: AsyncSession, user_id: str
) -> None:
    """started_at present but empty -> falsy branch keeps started_at None."""
    snap = {"track": "inbox", "started_at": ""}
    card = await _add_card(
        session,
        user_id,
        source_id="cc-9",
        track="inbox",
        completed_at=utcnow(),
        cleanup_status="pending",
        cleanup_scheduled_at=utcnow() + timedelta(seconds=10),
        cleanup_undo_state=json.dumps(snap),
    )
    result = await card_service.cancel_cleanup(session, user_id, card.id)
    assert isinstance(result, Card)
    assert result.started_at is None


async def test_cancel_cleanup_reading_list_unread_reverts(
    session: AsyncSession, user_id: str
) -> None:
    snap = {"track": "reading_list", "started_at": None, "was_reading_list_unread": True}
    card = await _add_card(
        session,
        user_id,
        source_id="cc-10",
        track="reading_list",
        completed_at=utcnow(),
        cleanup_status="pending",
        cleanup_scheduled_at=utcnow() + timedelta(seconds=10),
        cleanup_undo_state=json.dumps(snap),
    )
    result = await card_service.cancel_cleanup(session, user_id, card.id)
    assert isinstance(result, Card)
    assert result.track == "reading_list"
    assert result.completed_at is None
    assert result.cleanup_status == "not_applicable"


async def test_cancel_cleanup_handles_naive_scheduled_at(
    session: AsyncSession, user_id: str
) -> None:
    """A naive input value must still compare without raising."""
    naive_scheduled = (datetime.now(UTC) + timedelta(seconds=10)).replace(tzinfo=None)
    snap = {"track": "inbox", "started_at": None}
    card = await _add_card(
        session,
        user_id,
        source_id="cc-11",
        track="inbox",
        completed_at=utcnow(),
        cleanup_status="pending",
        cleanup_scheduled_at=naive_scheduled,
        cleanup_undo_state=json.dumps(snap),
    )
    result = await card_service.cancel_cleanup(session, user_id, card.id)
    assert isinstance(result, Card)


# ---------------------------------------------------------------------------
# retry_cleanup
# ---------------------------------------------------------------------------


async def test_retry_cleanup_unknown_returns_none(session: AsyncSession, user_id: str) -> None:
    assert await card_service.retry_cleanup(session, user_id, uuid.uuid4()) is None


async def test_retry_cleanup_non_mattermost_no_op(session: AsyncSession, user_id: str) -> None:
    card = await _add_card(
        session,
        user_id,
        source_id="r1",
        source="github",
        completed_at=utcnow(),
        cleanup_status="failed",
    )
    updated = await card_service.retry_cleanup(session, user_id, card.id)
    assert updated is not None
    assert updated.cleanup_status == "failed"


async def test_retry_cleanup_uncompleted_no_op(session: AsyncSession, user_id: str) -> None:
    card = await _add_card(
        session,
        user_id,
        source_id="r2",
        source="mattermost",
        cleanup_status="failed",
    )
    updated = await card_service.retry_cleanup(session, user_id, card.id)
    assert updated.cleanup_status == "failed"


async def test_retry_cleanup_reading_list_no_op(session: AsyncSession, user_id: str) -> None:
    card = await _add_card(
        session,
        user_id,
        source_id="r3",
        source="mattermost",
        track="reading_list",
        completed_at=utcnow(),
        cleanup_status="failed",
    )
    updated = await card_service.retry_cleanup(session, user_id, card.id)
    assert updated.cleanup_status == "failed"


async def test_retry_cleanup_resets_state(session: AsyncSession, user_id: str) -> None:
    card = await _add_card(
        session,
        user_id,
        source_id="r4",
        source="mattermost",
        track="inbox",
        completed_at=utcnow(),
        cleanup_status="failed",
        cleanup_attempts=3,
        cleanup_last_error="kapot",
        cleanup_last_attempt_at=utcnow(),
    )
    updated = await card_service.retry_cleanup(session, user_id, card.id)
    assert updated.cleanup_status == "pending"
    assert updated.cleanup_attempts == 0
    assert updated.cleanup_last_error is None
    assert updated.cleanup_last_attempt_at is None


# ---------------------------------------------------------------------------
# update_notes
# ---------------------------------------------------------------------------


async def test_update_notes_unknown_returns_none(session: AsyncSession, user_id: str) -> None:
    assert await card_service.update_notes(session, user_id, uuid.uuid4(), "x") is None


async def test_update_notes_writes_value(session: AsyncSession, user_id: str) -> None:
    card = await _add_card(session, user_id, source_id="n1")
    updated = await card_service.update_notes(session, user_id, card.id, "hello")
    assert updated is not None
    assert updated.notes == "hello"


# ---------------------------------------------------------------------------
# mark_viewed
# ---------------------------------------------------------------------------


async def test_mark_viewed_unknown_returns_none(session: AsyncSession, user_id: str) -> None:
    assert await card_service.mark_viewed(session, user_id, uuid.uuid4()) is None


async def test_mark_viewed_sets_then_no_op(session: AsyncSession, user_id: str) -> None:
    card = await _add_card(session, user_id, source_id="v1")
    first = await card_service.mark_viewed(session, user_id, card.id)
    assert first.viewed_at is not None
    captured = first.viewed_at
    second = await card_service.mark_viewed(session, user_id, card.id)
    assert second.viewed_at == captured  # branch where viewed_at is already set


# ---------------------------------------------------------------------------
# renumber_column_if_needed
# ---------------------------------------------------------------------------


async def test_renumber_no_op_for_zero_or_one_card(session: AsyncSession, user_id: str) -> None:
    # Zero rows - nothing to renumber.
    await card_service.renumber_column_if_needed(session, user_id, "inbox")
    # One row - len < 2 short-circuits.
    await _add_card(session, user_id, source_id="solo", position=42)
    await card_service.renumber_column_if_needed(session, user_id, "inbox")


async def test_renumber_no_op_when_well_spaced(session: AsyncSession, user_id: str) -> None:
    """spread <= 1_000_000 and min_gap >= 2 -> the for-loop is skipped."""
    await _add_card(session, user_id, source_id="a", position=100)
    await _add_card(session, user_id, source_id="b", position=200)
    await card_service.renumber_column_if_needed(session, user_id, "inbox")
    # Positions unchanged.
    from sqlalchemy import select

    rows = list(
        (
            await session.execute(
                select(Card)
                .where(Card.user_id == user_id, Card.track == "inbox")
                .order_by(Card.position)
            )
        )
        .scalars()
        .all()
    )
    assert [r.position for r in rows] == [100, 200]


async def test_renumber_repacks_when_min_gap_too_small(session: AsyncSession, user_id: str) -> None:
    await _add_card(session, user_id, source_id="a", position=100)
    await _add_card(session, user_id, source_id="b", position=101)  # gap = 1 < 2
    await card_service.renumber_column_if_needed(session, user_id, "inbox")
    from sqlalchemy import select

    rows = list(
        (
            await session.execute(
                select(Card)
                .where(Card.user_id == user_id, Card.track == "inbox")
                .order_by(Card.position)
            )
        )
        .scalars()
        .all()
    )
    assert [r.position for r in rows] == [100, 200]


async def test_renumber_repacks_when_spread_too_large(session: AsyncSession, user_id: str) -> None:
    await _add_card(session, user_id, source_id="a", position=100)
    await _add_card(session, user_id, source_id="b", position=200)
    await _add_card(session, user_id, source_id="c", position=2_000_000)
    await card_service.renumber_column_if_needed(session, user_id, "inbox")
    from sqlalchemy import select

    rows = list(
        (
            await session.execute(
                select(Card)
                .where(Card.user_id == user_id, Card.track == "inbox")
                .order_by(Card.position)
            )
        )
        .scalars()
        .all()
    )
    assert [r.position for r in rows] == [100, 200, 300]


# ---------------------------------------------------------------------------
# _ensure_aware helper - tested via the public surface above, but a
# direct edge-case for None.
# ---------------------------------------------------------------------------


def test_ensure_aware_none_returns_none() -> None:
    assert card_service._ensure_aware(None) is None


def test_ensure_aware_aware_pass_through() -> None:
    dt = datetime.now(UTC)
    assert card_service._ensure_aware(dt) is dt


def test_ensure_aware_naive_attaches_utc() -> None:
    # Naive datetime is exactly the input the helper exists to fix; tzinfo intentional.
    dt = datetime(2026, 1, 1)  # noqa: DTZ001
    out = card_service._ensure_aware(dt)
    assert out is not None
    assert out.tzinfo is UTC


# Re-export pytest to keep the linter happy if no asyncio markers.
_ = pytest
