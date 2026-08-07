"""Card service - list, patch, mark-viewed."""

import uuid
from datetime import datetime, timedelta
from typing import Literal

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..models import Card
from ..models.base import utcnow
from ..models.card import CardCleanupStatus, CardSource, CardTrack

# Window during which the user can undo the cleanup before the MM unsave is
# actually fired. Keep this synced with the frontend toast duration.
CLEANUP_UNDO_WINDOW_SECONDS = 10


async def list_cards(
    session: AsyncSession,
    user_id: uuid.UUID,
    stage: str | None = None,
    limit: int | None = None,
    offset: int = 0,
    has_notes: bool | None = None,
) -> tuple[list[Card], int, bool]:
    """Return (items, total, has_more).

    Default (no stage): all non-completed inbox cards + 50 most recent completed.
    stage='voltooid': paginated by completed_at desc.
    stage='doe-nu': started_at IS NOT NULL AND completed_at IS NULL.
    stage='backlog': started_at IS NULL AND completed_at IS NULL AND viewed_at IS NOT NULL.
    stage='nieuw': started_at IS NULL AND completed_at IS NULL AND viewed_at IS NULL.
    has_notes=True: every card (any track, any completion state) with a
    non-blank note, for the Notities overview. Takes priority over stage.
    Matches retention_service.purge_completed_cards, which spares noted
    cards regardless of track.

    Waggle is Mattermost-only; legacy GitHub rows are filtered out
    non-destructively (kept in DB, not shown).
    """
    if has_notes:
        # SQL != "" is only a cheap pre-filter: a whitespace-only note must
        # still be excluded, matching what retention_service spares (see
        # purge_completed_cards). TRIM differs by dialect on newlines, so the
        # real check stays in Python, on both sides.
        q = (
            select(Card)
            .where(
                Card.user_id == user_id,
                Card.source == CardSource.MATTERMOST,
                Card.notes != "",
            )
            .order_by(Card.position, Card.id)
        )
        rows = list((await session.execute(q)).scalars().all())
        items = [c for c in rows if (c.notes or "").strip()]
        return items, len(items), False

    if stage == "voltooid":
        effective_limit = limit if limit is not None else 50
        count_q = (
            select(func.count())
            .select_from(Card)
            .where(
                Card.user_id == user_id,
                Card.completed_at.isnot(None),
                Card.track == CardTrack.INBOX,
                Card.source == CardSource.MATTERMOST,
            )
        )
        total = (await session.execute(count_q)).scalar_one()
        q = (
            select(Card)
            .where(
                Card.user_id == user_id,
                Card.completed_at.isnot(None),
                Card.track == CardTrack.INBOX,
                Card.source == CardSource.MATTERMOST,
            )
            .order_by(Card.completed_at.desc(), Card.id)
            .offset(offset)
            .limit(effective_limit)
        )
        items = list((await session.execute(q)).scalars().all())
        return items, total, (offset + len(items)) < total

    if stage == "doe-nu":
        q = (
            select(Card)
            .where(
                Card.user_id == user_id,
                Card.track == CardTrack.INBOX,
                Card.started_at.isnot(None),
                Card.completed_at.is_(None),
                Card.source == CardSource.MATTERMOST,
            )
            .order_by(Card.position, Card.id)
        )
        items = list((await session.execute(q)).scalars().all())
        return items, len(items), False

    if stage == "backlog":
        q = (
            select(Card)
            .where(
                Card.user_id == user_id,
                Card.track == CardTrack.INBOX,
                Card.started_at.is_(None),
                Card.completed_at.is_(None),
                Card.viewed_at.isnot(None),
                Card.source == CardSource.MATTERMOST,
            )
            .order_by(Card.position, Card.id)
        )
        items = list((await session.execute(q)).scalars().all())
        return items, len(items), False

    if stage == "nieuw":
        q = (
            select(Card)
            .where(
                Card.user_id == user_id,
                Card.track == CardTrack.INBOX,
                Card.started_at.is_(None),
                Card.completed_at.is_(None),
                Card.viewed_at.is_(None),
                Card.source == CardSource.MATTERMOST,
            )
            .order_by(Card.position, Card.id)
        )
        items = list((await session.execute(q)).scalars().all())
        return items, len(items), False

    # Default: all active inbox cards + latest 50 completed. Reading-list lives on its
    # own page, so it is intentionally excluded from the focus default.
    active_q = (
        select(Card)
        .where(
            Card.user_id == user_id,
            Card.track == CardTrack.INBOX,
            Card.completed_at.is_(None),
            Card.source == CardSource.MATTERMOST,
        )
        .order_by(Card.position, Card.id)
    )
    active = list((await session.execute(active_q)).scalars().all())

    done_q = (
        select(Card)
        .where(
            Card.user_id == user_id,
            Card.track == CardTrack.INBOX,
            Card.completed_at.isnot(None),
            Card.source == CardSource.MATTERMOST,
        )
        .order_by(Card.completed_at.desc())
        .limit(50)
    )
    done = list((await session.execute(done_q)).scalars().all())

    total_done = (
        await session.execute(
            select(func.count())
            .select_from(Card)
            .where(
                Card.user_id == user_id,
                Card.track == CardTrack.INBOX,
                Card.completed_at.isnot(None),
                Card.source == CardSource.MATTERMOST,
            )
        )
    ).scalar_one()

    items = active + done
    total = len(active) + total_done
    has_more = total_done > 50
    return items, total, has_more


async def list_reading_list(
    session: AsyncSession,
    user_id: uuid.UUID,
    read_filter: str = "all",
) -> list[Card]:
    """Return reading-list items, sorted by updated_at desc.

    read_filter: 'unread' (completed_at NULL), 'read' (NOT NULL), 'all'.

    Waggle is Mattermost-only; legacy GitHub rows are filtered out
    non-destructively.
    """
    q = select(Card).where(
        Card.user_id == user_id,
        Card.track == CardTrack.READING_LIST,
        Card.source == CardSource.MATTERMOST,
    )
    if read_filter == "unread":
        q = q.where(Card.completed_at.is_(None))
    elif read_filter == "read":
        q = q.where(Card.completed_at.isnot(None))
    q = q.order_by(Card.updated_at.desc(), Card.id)
    return list((await session.execute(q)).scalars().all())


async def get_card(session: AsyncSession, user_id: uuid.UUID, card_id: uuid.UUID) -> Card | None:
    """Fetch a card by id, scoped to user_id. Returns None if not found or
    belongs to a different user (callers treat both cases as 404)."""
    result = await session.execute(select(Card).where(Card.id == card_id, Card.user_id == user_id))
    return result.scalar_one_or_none()


async def patch_card(
    session: AsyncSession,
    user_id: uuid.UUID,
    card_id: uuid.UUID,
    new_track: str | None = None,
    new_position: int | None = None,
    *,
    started_at_set: bool = False,
    new_started_at: datetime | None = None,
    completed_at_set: bool = False,
    new_completed_at: datetime | None = None,
    bubble_up_at_set: bool = False,
    new_bubble_up_at: datetime | None = None,
    viewed_at_set: bool = False,
    new_viewed_at: datetime | None = None,
) -> Card | None:
    """Patch one or more fields.

    Tri-state semantics: `<field>_set=False` means leave unchanged;
    `<field>_set=True` with None means clear; with datetime means set.
    """
    card = await get_card(session, user_id, card_id)
    if card is None:
        return None

    was_completed = card.completed_at is not None
    was_not_completed = not was_completed
    was_unread_on_reading_list = card.track == CardTrack.READING_LIST and card.completed_at is None

    if new_track is not None:
        card.track = CardTrack(new_track)
    if new_position is not None:
        card.position = new_position
    if started_at_set:
        card.started_at = new_started_at
    if completed_at_set:
        card.completed_at = new_completed_at
    if bubble_up_at_set:
        card.bubble_up_at = new_bubble_up_at
    if viewed_at_set:
        card.viewed_at = new_viewed_at

    scheduled = utcnow() + timedelta(seconds=CLEANUP_UNDO_WINDOW_SECONDS)

    # When an MM inbox card transitions to completed -> queue cleanup.
    if (
        completed_at_set
        and new_completed_at is not None
        and was_not_completed
        and card.track == CardTrack.INBOX
        and card.source == CardSource.MATTERMOST
    ):
        # Snapshot state before setting completed_at (track/started_at already updated).
        pre_snap = {
            "track": card.track,
            "started_at": card.started_at.isoformat() if card.started_at else None,
        }
        card.cleanup_undo_state = pre_snap
        card.cleanup_status = CardCleanupStatus.PENDING
        card.cleanup_attempts = 0
        card.cleanup_last_attempt_at = None
        card.cleanup_last_error = None
        card.cleanup_scheduled_at = scheduled

    # Reading-list equivalent: unread -> read triggers cleanup.
    if (
        card.source == CardSource.MATTERMOST
        and card.track == CardTrack.READING_LIST
        and was_unread_on_reading_list
        and completed_at_set
        and new_completed_at is not None
    ):
        pre_snap = {
            "track": "reading_list",
            "started_at": None,
            "was_reading_list_unread": True,
        }
        card.cleanup_undo_state = pre_snap
        card.cleanup_status = CardCleanupStatus.PENDING
        card.cleanup_attempts = 0
        card.cleanup_last_attempt_at = None
        card.cleanup_last_error = None
        card.cleanup_scheduled_at = scheduled

    # Completing a card: clear bubble_up_at (finished = no more scheduling).
    if completed_at_set and new_completed_at is not None and was_not_completed:
        card.bubble_up_at = None

    # Track change inbox -> reading_list: clear started_at (no 'Doe nu' on reading list).
    if new_track == "reading_list":
        card.started_at = None
        card.bubble_up_at = None

    # Track change reading_list -> inbox: clear completed_at (start fresh).
    if new_track == "inbox" and card.completed_at is not None:
        card.completed_at = None
        # Clear any stale cleanup state when moving back to inbox.
        data = dict(card.source_data or {})
        if data.pop("auto_done_reason", None):
            card.source_data = data
        card.cleanup_scheduled_at = None
        if card.cleanup_status == CardCleanupStatus.PENDING:
            card.cleanup_status = CardCleanupStatus.NOT_APPLICABLE
            card.cleanup_attempts = 0
            card.cleanup_last_attempt_at = None
            card.cleanup_last_error = None

    # Moving out of completed (inbox): remove auto_done_reason + cancel pending cleanup.
    if was_completed and completed_at_set and new_completed_at is None:
        data = dict(card.source_data or {})
        if data.pop("auto_done_reason", None):
            card.source_data = data
        card.cleanup_scheduled_at = None
        if card.cleanup_status == CardCleanupStatus.PENDING:
            card.cleanup_status = CardCleanupStatus.NOT_APPLICABLE
            card.cleanup_attempts = 0
            card.cleanup_last_attempt_at = None
            card.cleanup_last_error = None

    card.updated_at = utcnow()
    await session.flush()
    return card


CancelCleanupResult = Card | Literal["expired"] | None


async def cancel_cleanup(
    session: AsyncSession, user_id: uuid.UUID, card_id: uuid.UUID
) -> CancelCleanupResult:
    """Cancel a scheduled MM cleanup during the undo window.

    Returns:
        Card: cleanup successfully cancelled and previous state restored.
        "expired": cancel-window already passed.
        None: card_id not found (or belongs to a different user).
    """
    card = await get_card(session, user_id, card_id)
    if card is None:
        return None

    scheduled = card.cleanup_scheduled_at
    if (
        card.cleanup_status != CardCleanupStatus.PENDING
        or scheduled is None
        or scheduled <= utcnow()
    ):
        return "expired"

    # Restore the pre-complete state from the JSON snapshot.
    snap: dict = {}
    if card.cleanup_undo_state:
        snap = card.cleanup_undo_state

    if snap.get("was_reading_list_unread"):
        # Reading-list "marked as read" cancel: flip back to unread.
        card.completed_at = None
    else:
        # Inbox card cancel: restore track + started_at, clear completed_at.
        pre_started_raw = snap.get("started_at")
        # The snapshot is JSON, so a bare assignment would put an unchecked
        # string in an enum column and fail the CHECK on flush, not here.
        try:
            card.track = CardTrack(snap.get("track", CardTrack.INBOX))
        except ValueError:
            card.track = CardTrack.INBOX
        if pre_started_raw:
            try:
                card.started_at = datetime.fromisoformat(pre_started_raw)
            except ValueError:
                card.started_at = None
        else:
            card.started_at = None
        card.completed_at = None

    card.cleanup_undo_state = None
    card.cleanup_status = CardCleanupStatus.NOT_APPLICABLE
    card.cleanup_attempts = 0
    card.cleanup_last_attempt_at = None
    card.cleanup_last_error = None
    card.cleanup_scheduled_at = None
    card.updated_at = utcnow()
    await session.flush()
    return card


async def retry_cleanup(
    session: AsyncSession, user_id: uuid.UUID, card_id: uuid.UUID
) -> Card | None:
    """Reset cleanup_status to pending so the next sync retries.
    Only operates on completed MM inbox cards. No effect otherwise."""
    card = await get_card(session, user_id, card_id)
    if card is None:
        return None
    if (
        card.source != CardSource.MATTERMOST
        or card.completed_at is None
        or card.track != CardTrack.INBOX
    ):
        return card
    card.cleanup_status = CardCleanupStatus.PENDING
    card.cleanup_attempts = 0
    card.cleanup_last_attempt_at = None
    card.cleanup_last_error = None
    card.updated_at = utcnow()
    await session.flush()
    return card


async def update_notes(
    session: AsyncSession, user_id: uuid.UUID, card_id: uuid.UUID, notes: str
) -> Card | None:
    card = await get_card(session, user_id, card_id)
    if card is None:
        return None
    card.notes = notes
    card.updated_at = utcnow()
    await session.flush()
    return card


async def mark_viewed(session: AsyncSession, user_id: uuid.UUID, card_id: uuid.UUID) -> Card | None:
    card = await get_card(session, user_id, card_id)
    if card is None:
        return None
    if card.viewed_at is None:
        card.viewed_at = utcnow()
        await session.flush()
    return card


async def renumber_column_if_needed(session: AsyncSession, user_id: uuid.UUID, track: str) -> None:
    """Renumber positions in a track when they get too densely packed."""
    q = (
        select(Card)
        .where(Card.user_id == user_id, Card.track == track)
        .order_by(Card.position, Card.id)
    )
    cards = list((await session.execute(q)).scalars().all())
    if len(cards) < 2:
        return
    spread = cards[-1].position - cards[0].position
    min_gap = min(cards[i + 1].position - cards[i].position for i in range(len(cards) - 1))
    if spread > 1_000_000 or min_gap < 2:
        for i, card in enumerate(cards):
            card.position = (i + 1) * 100
        await session.flush()
