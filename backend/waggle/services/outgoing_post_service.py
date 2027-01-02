"""Service layer for drafts and scheduled posts.

Handles:
- Draft upsert / read / delete (single draft per card via partial unique index).
- Scheduled-post create with idempotency-key dedupe, list, patch, cancel.
- File-ref reconciliation: when a post's file_refs change, refs that are no
  longer referenced by ANY active row get their on-disk dirs deleted.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import and_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from ..models import Card, OutgoingPost
from ..models.base import utcnow
from ..models.outgoing_post import (
    TERMINAL_STATES,
    CancellationReason,
    ChannelType,
    OutgoingDestination,
    OutgoingState,
)
from ..schemas.outgoing_post import OutgoingFileRef
from . import outgoing_files

# Minimum offset between now and scheduled_at - posts due in <60s are
# effectively "send now"; reject those at the scheduling boundary.
MIN_SCHEDULE_OFFSET = timedelta(seconds=60)


class DraftNotFoundError(Exception):
    pass


class ScheduledPostNotFoundError(Exception):
    pass


class ScheduledPostLockedError(Exception):
    """Cancel/edit attempted on a row already in state='sending'."""


class ScheduledAtInPastError(Exception):
    pass


class FileRefMissingError(Exception):
    """A file_ref in the request doesn't exist on disk."""


class ScheduledPostUnroutableError(Exception):
    """Retry of a row with neither a card nor a stored channel to send to."""


def _file_entries_from_refs(refs: list[str], user_id: uuid.UUID) -> list[dict[str, Any]]:
    """Build the JSON `files` payload from refs the caller owns.

    Every route that accepts file_refs goes through here, so ownership is enforced in
    one place rather than in five. A ref belonging to someone else raises the same
    FileRefMissingError as one that does not exist: no row can ever point at another
    user's file, which is what makes _delete_orphan_refs and wipe_done safe by
    construction.
    """
    entries: list[dict[str, Any]] = []
    for ref in refs:
        try:
            info = outgoing_files.stat_ref(ref, user_id)
        except outgoing_files.FileNotFoundLocalError as exc:
            raise FileRefMissingError(ref) from exc
        entries.append({"ref": info.ref, "name": info.name, "mime": info.mime, "size": info.size})
    return entries


def _validate_scheduled_at(scheduled_at: datetime) -> None:
    """Reject scheduled_at < now + MIN_SCHEDULE_OFFSET."""
    if scheduled_at < utcnow() + MIN_SCHEDULE_OFFSET:
        seconds = MIN_SCHEDULE_OFFSET.total_seconds()
        raise ScheduledAtInPastError(f"scheduled_at must be at least {seconds:.0f}s in the future")


async def _replace_files(
    session: AsyncSession, op: OutgoingPost, file_refs: list[str], user_id: uuid.UUID
) -> None:
    """Swap op.files to `file_refs` and delete refs no longer held by any active row.

    Owns only the swap + orphan cleanup (and the flush they need); the caller keeps
    control of updated_at and any further flush. The orphan-deletion rule is
    safety-critical (see wipe_done), so this stays its single home instead of being
    copy-pasted into every write path.
    """
    file_entries = _file_entries_from_refs(file_refs, user_id)
    old_refs = {f["ref"] for f in (op.files or [])}
    new_refs = {f["ref"] for f in file_entries}
    op.files = file_entries
    await session.flush()
    await _delete_orphan_refs(session, old_refs - new_refs, user_id)


# ---------- Drafts ----------------------------------------------------------


async def get_draft(
    session: AsyncSession, user_id: uuid.UUID, card_id: uuid.UUID
) -> OutgoingPost | None:
    q = select(OutgoingPost).where(
        OutgoingPost.user_id == user_id,
        OutgoingPost.card_id == card_id,
        OutgoingPost.state == OutgoingState.DRAFT,
    )
    return (await session.execute(q)).scalar_one_or_none()


async def list_drafts(session: AsyncSession, user_id: uuid.UUID) -> list[OutgoingPost]:
    """Every draft this user owns, newest edit first."""
    q = (
        select(OutgoingPost)
        .where(OutgoingPost.user_id == user_id, OutgoingPost.state == OutgoingState.DRAFT)
        .order_by(OutgoingPost.updated_at.desc())
    )
    return list((await session.execute(q)).scalars().all())


async def _card_account_id(
    session: AsyncSession, user_id: uuid.UUID, card_id: uuid.UUID
) -> uuid.UUID | None:
    """The server-instance the card belongs to (so the outbox row sends via it)."""
    return (
        await session.execute(
            select(Card.account_id).where(Card.id == card_id, Card.user_id == user_id)
        )
    ).scalar_one_or_none()


async def upsert_draft(
    session: AsyncSession,
    user_id: uuid.UUID,
    card_id: uuid.UUID,
    content: str,
    file_refs: list[str] | None,
) -> OutgoingPost:
    """Create or update the draft for a card. Single-tenant on (card_id, draft).

    `file_refs is None` means "leave the attachments untouched" - only content changes.
    A list (including []) replaces them; refs that drop off are deleted from disk.
    """
    existing = await get_draft(session, user_id, card_id)
    if existing is not None:
        existing.content = content
        existing.updated_at = utcnow()
        if file_refs is not None:
            await _replace_files(session, existing, file_refs, user_id)
        else:
            await session.flush()
        return existing

    op = OutgoingPost(
        user_id=user_id,
        card_id=card_id,
        account_id=await _card_account_id(session, user_id, card_id),
        state=OutgoingState.DRAFT,
        content=content,
        files=_file_entries_from_refs(file_refs, user_id) if file_refs else [],
    )
    session.add(op)
    await session.flush()
    return op


async def delete_draft(session: AsyncSession, user_id: uuid.UUID, card_id: uuid.UUID) -> bool:
    existing = await get_draft(session, user_id, card_id)
    if existing is None:
        return False
    refs = {f["ref"] for f in (existing.files or [])}
    await session.delete(existing)
    await session.flush()
    await _delete_orphan_refs(session, refs, user_id)
    return True


# ---------- New-message draft: the per-user singleton -----------


async def get_new_message_draft_by_id(
    session: AsyncSession, user_id: uuid.UUID, draft_id: uuid.UUID
) -> OutgoingPost | None:
    """A specific new-message draft owned by the user (card_id IS NULL, state='draft')."""
    q = select(OutgoingPost).where(
        OutgoingPost.id == draft_id,
        OutgoingPost.user_id == user_id,
        OutgoingPost.card_id.is_(None),
        # A Postvak reply concept is card-less too; sent as a new message it
        # would land outside its thread.
        OutgoingPost.root_id.is_(None),
        OutgoingPost.state == OutgoingState.DRAFT,
    )
    return (await session.execute(q)).scalar_one_or_none()


def _apply_new_message_draft(
    op: OutgoingPost,
    *,
    content: str,
    account_id: uuid.UUID | None,
    channel_id: str | None,
    channel_type: str | None,
    channel_display_name: str | None,
    team_display_name: str | None,
    dm_user_id: str | None,
    dm_display_name: str | None,
) -> None:
    op.content = content
    op.account_id = account_id
    op.channel_id = channel_id
    op.channel_type = ChannelType(channel_type) if channel_type is not None else None
    op.channel_display_name = channel_display_name
    op.team_display_name = team_display_name
    op.dm_user_id = dm_user_id
    op.dm_display_name = dm_display_name


async def create_new_message_draft(
    session: AsyncSession,
    user_id: uuid.UUID,
    *,
    content: str,
    file_refs: list[str] | None,
    account_id: uuid.UUID | None = None,
    channel_id: str | None,
    channel_type: str | None,
    channel_display_name: str | None,
    team_display_name: str | None,
    dm_user_id: str | None,
    dm_display_name: str | None,
) -> OutgoingPost:
    """Create a new new-message draft. No target validation here - a draft may name a
    person before a DM channel exists; validation is at submit-time."""
    op = OutgoingPost(
        user_id=user_id,
        card_id=None,
        account_id=account_id,
        state=OutgoingState.DRAFT,
        content=content,
        channel_id=channel_id,
        channel_type=ChannelType(channel_type) if channel_type is not None else None,
        channel_display_name=channel_display_name,
        team_display_name=team_display_name,
        dm_user_id=dm_user_id,
        dm_display_name=dm_display_name,
        files=_file_entries_from_refs(file_refs, user_id) if file_refs else [],
    )
    session.add(op)
    await session.flush()
    return op


async def update_new_message_draft(
    session: AsyncSession,
    user_id: uuid.UUID,
    draft_id: uuid.UUID,
    *,
    content: str,
    file_refs: list[str] | None,
    account_id: uuid.UUID | None = None,
    channel_id: str | None,
    channel_type: str | None,
    channel_display_name: str | None,
    team_display_name: str | None,
    dm_user_id: str | None,
    dm_display_name: str | None,
) -> OutgoingPost | None:
    """Update a specific new-message draft. Returns None if it no longer exists
    (deleted or already sent). `file_refs is None` leaves attachments untouched."""
    op = await get_new_message_draft_by_id(session, user_id, draft_id)
    if op is None:
        return None
    _apply_new_message_draft(
        op,
        content=content,
        account_id=account_id,
        channel_id=channel_id,
        channel_type=channel_type,
        channel_display_name=channel_display_name,
        team_display_name=team_display_name,
        dm_user_id=dm_user_id,
        dm_display_name=dm_display_name,
    )
    op.updated_at = utcnow()
    if file_refs is not None:
        await _replace_files(session, op, file_refs, user_id)
    else:
        await session.flush()
    return op


async def delete_new_message_draft_by_id(
    session: AsyncSession, user_id: uuid.UUID, draft_id: uuid.UUID
) -> bool:
    op = await get_new_message_draft_by_id(session, user_id, draft_id)
    if op is None:
        return False
    refs = {f["ref"] for f in (op.files or [])}
    await session.delete(op)
    await session.flush()
    await _delete_orphan_refs(session, refs, user_id)
    return True


# ---------- Postvak reply drafts: by id, several per thread may exist ---------


def _reply_drafts():
    """Card-less drafts with a thread: the concepts of Postvak replies."""
    return select(OutgoingPost).where(
        OutgoingPost.card_id.is_(None),
        OutgoingPost.root_id.is_not(None),
        OutgoingPost.state == OutgoingState.DRAFT,
    )


async def list_reply_drafts(
    session: AsyncSession, user_id: uuid.UUID, account_id: uuid.UUID, root_id: str
) -> list[OutgoingPost]:
    """The concepts of replies to one thread, newest edit first."""
    q = (
        _reply_drafts()
        .where(
            OutgoingPost.user_id == user_id,
            OutgoingPost.account_id == account_id,
            OutgoingPost.root_id == root_id,
        )
        .order_by(OutgoingPost.updated_at.desc())
    )
    return list((await session.execute(q)).scalars().all())


async def get_reply_draft(
    session: AsyncSession, user_id: uuid.UUID, draft_id: uuid.UUID
) -> OutgoingPost | None:
    q = _reply_drafts().where(OutgoingPost.id == draft_id, OutgoingPost.user_id == user_id)
    return (await session.execute(q)).scalar_one_or_none()


async def create_reply_draft(
    session: AsyncSession,
    user_id: uuid.UUID,
    *,
    account_id: uuid.UUID,
    channel_id: str,
    root_id: str,
    content: str,
    file_refs: list[str] | None,
    channel_type: str | None,
    channel_display_name: str | None,
    team_display_name: str | None,
) -> OutgoingPost:
    """A new concept of a Postvak reply to the thread `root_id`."""
    op = OutgoingPost(
        user_id=user_id,
        card_id=None,
        account_id=account_id,
        channel_id=channel_id,
        root_id=root_id,
        channel_type=ChannelType(channel_type) if channel_type is not None else None,
        channel_display_name=channel_display_name,
        team_display_name=team_display_name,
        state=OutgoingState.DRAFT,
        content=content,
        files=_file_entries_from_refs(file_refs, user_id) if file_refs else [],
    )
    session.add(op)
    await session.flush()
    return op


async def update_reply_draft(
    session: AsyncSession,
    user_id: uuid.UUID,
    draft_id: uuid.UUID,
    *,
    content: str,
    file_refs: list[str] | None,
) -> OutgoingPost | None:
    """Replace a concept's text and, unless `file_refs` is None, its files.
    None when it no longer exists (deleted or sent). Its thread never changes."""
    op = await get_reply_draft(session, user_id, draft_id)
    if op is None:
        return None
    op.content = content
    op.updated_at = utcnow()
    if file_refs is not None:
        await _replace_files(session, op, file_refs, user_id)
    else:
        await session.flush()
    return op


async def delete_reply_draft(
    session: AsyncSession, user_id: uuid.UUID, draft_id: uuid.UUID
) -> bool:
    op = await get_reply_draft(session, user_id, draft_id)
    if op is None:
        return False
    refs = {f["ref"] for f in (op.files or [])}
    await session.delete(op)
    await session.flush()
    await _delete_orphan_refs(session, refs, user_id)
    return True


# ---------- Scheduled posts -------------------------------------------------


async def create_scheduled(
    session: AsyncSession,
    user_id: uuid.UUID,
    card_id: uuid.UUID,
    *,
    content: str,
    scheduled_at: datetime,
    abort_on_thread_change: bool,
    mark_card_done_on_send: bool,
    file_refs: list[str],
    sequence: int,
    idempotency_key: str | None,
    thread_baseline: dict[str, Any] | None,
    destination: OutgoingDestination,
) -> OutgoingPost:
    """Create a scheduled post. Idempotency-key dedupe returns existing row."""
    if idempotency_key:
        # Dedupe on (user_id, idempotency_key) - the actual DB UNIQUE. Runs before
        # the scheduled_at check so a boundary retry returns the existing row rather
        # than tripping "in the past" on wall-clock drift. Not card-scoped: the
        # unique index ignores card_id, so a card-scoped re-fetch could miss the
        # blocking row and turn a benign retry into a 500.
        existing = await _find_by_idempotency(session, user_id, idempotency_key)
        if existing is not None:
            return existing
    _validate_scheduled_at(scheduled_at)

    file_entries = _file_entries_from_refs(file_refs, user_id) if file_refs else []
    op = OutgoingPost(
        user_id=user_id,
        card_id=card_id,
        account_id=await _card_account_id(session, user_id, card_id),
        state=OutgoingState.SCHEDULED,
        content=content,
        scheduled_at=_ensure_utc(scheduled_at),
        sequence=sequence,
        abort_on_thread_change=abort_on_thread_change,
        mark_card_done_on_send=mark_card_done_on_send,
        thread_baseline=thread_baseline,
        files=file_entries,
        idempotency_key=idempotency_key,
        destination=destination,
    )
    session.add(op)
    try:
        await session.flush()
    except IntegrityError:
        # Race: a concurrent request beat us to the unique key. Re-fetch and
        # return the existing row.
        await session.rollback()
        if idempotency_key:
            existing = await _find_by_idempotency(session, user_id, idempotency_key)
            if existing is not None:
                return existing
        raise
    return op


async def _find_by_idempotency(
    session: AsyncSession, user_id: uuid.UUID, idempotency_key: str
) -> OutgoingPost | None:
    """Look up a row by (user_id, idempotency_key) - the new-message dedupe key.

    Deliberately NOT scoped by card_id: the DB UNIQUE is (user_id, idempotency_key)
    regardless of card, so a card-scoped re-fetch could miss the row that the
    unique index actually blocked and turn a benign retry into a 500.
    """
    return (
        await session.execute(
            select(OutgoingPost).where(
                OutgoingPost.user_id == user_id,
                OutgoingPost.idempotency_key == idempotency_key,
            )
        )
    ).scalar_one_or_none()


async def create_scheduled_new_message(
    session: AsyncSession,
    user_id: uuid.UUID,
    *,
    account_id: uuid.UUID,
    channel_id: str,
    channel_type: str | None,
    channel_display_name: str | None,
    team_display_name: str | None,
    content: str,
    scheduled_at: datetime,
    file_refs: list[str],
    sequence: int,
    idempotency_key: str | None,
    root_id: str | None = None,
    abort_on_thread_change: bool = False,
    thread_baseline: dict[str, Any] | None = None,
) -> OutgoingPost:
    """Create a new-message scheduled post. The caller (endpoint) has already
    validated the target and resolved a DM person to a real channel_id, so the
    row satisfies ck_outgoing_sendable_has_route on insert. Idempotency dedupe is
    on (user_id, idempotency_key), before the scheduled_at check so a boundary retry
    returns the existing row instead of tripping "in the past" on wall-clock drift.

    `root_id` turns the row into a reply in that thread: the Postvak resolves the
    root now, because at fire time there is no card to resolve it from, and it is
    also what `thread_baseline` was snapshotted from."""
    if idempotency_key:
        existing = await _find_by_idempotency(session, user_id, idempotency_key)
        if existing is not None:
            return existing
    _validate_scheduled_at(scheduled_at)

    file_entries = _file_entries_from_refs(file_refs, user_id) if file_refs else []
    op = OutgoingPost(
        user_id=user_id,
        card_id=None,
        account_id=account_id,
        channel_id=channel_id,
        channel_type=ChannelType(channel_type) if channel_type is not None else None,
        channel_display_name=channel_display_name,
        team_display_name=team_display_name,
        root_id=root_id,
        state=OutgoingState.SCHEDULED,
        content=content,
        scheduled_at=_ensure_utc(scheduled_at),
        sequence=sequence,
        abort_on_thread_change=abort_on_thread_change,
        thread_baseline=thread_baseline,
        files=file_entries,
        idempotency_key=idempotency_key,
    )
    session.add(op)
    try:
        await session.flush()
    except IntegrityError:
        await session.rollback()
        if idempotency_key:
            existing = await _find_by_idempotency(session, user_id, idempotency_key)
            if existing is not None:
                return existing
        raise
    return op


async def record_sent_message(
    session: AsyncSession,
    user_id: uuid.UUID,
    *,
    account_id: uuid.UUID,
    channel_id: str,
    channel_type: str | None,
    channel_display_name: str | None,
    team_display_name: str | None,
    content: str,
    files: list[dict[str, Any]],
    sent_post_id: str,
    root_id: str | None = None,
    idempotency_key: str | None = None,
) -> OutgoingPost:
    """Record a card-less message that has already left, as a `sent` row.

    A reply from the Postvak leaves no card, so this row is the only place it is
    ever visible afterwards. Written after the Mattermost create returns, so a
    failed send records nothing - the caller reports the failure instead.

    `scheduled_at` is stamped with the send moment rather than left NULL: the
    outbox orders on it, and "when it went out" is the honest answer for a
    message that was never queued.
    """
    now = utcnow()
    op = OutgoingPost(
        user_id=user_id,
        card_id=None,
        account_id=account_id,
        channel_id=channel_id,
        channel_type=ChannelType(channel_type) if channel_type is not None else None,
        channel_display_name=channel_display_name,
        team_display_name=team_display_name,
        root_id=root_id,
        state=OutgoingState.SENT,
        content=content,
        scheduled_at=now,
        sent_at=now,
        sent_post_id=sent_post_id,
        files=files,
        idempotency_key=idempotency_key,
    )
    session.add(op)
    await session.flush()
    return op


async def list_scheduled_for_card(
    session: AsyncSession, user_id: uuid.UUID, card_id: uuid.UUID, *, include_terminal: bool
) -> list[OutgoingPost]:
    """Posts for one card. include_terminal=False filters out sent/cancelled/failed."""
    conds = [
        OutgoingPost.user_id == user_id,
        OutgoingPost.card_id == card_id,
        OutgoingPost.state != OutgoingState.DRAFT,
    ]
    if not include_terminal:
        conds.append(OutgoingPost.state.notin_(TERMINAL_STATES))
    q = (
        select(OutgoingPost)
        .where(and_(*conds))
        .order_by(OutgoingPost.scheduled_at.asc(), OutgoingPost.sequence.asc())
    )
    return list((await session.execute(q)).scalars().all())


async def list_all_scheduled(
    session: AsyncSession, user_id: uuid.UUID, *, state_filter: str | None
) -> list[OutgoingPost]:
    """Top-level list of outgoing posts. state_filter:
    - 'pending': scheduled + sending
    - 'cancelled': cancelled only
    - 'failed': failed only
    - 'sent': sent
    - 'everything': every non-draft state, sent included
    - 'all' / None: scheduled + sending + cancelled + failed (no sent, no draft)
    """
    conds = [OutgoingPost.user_id == user_id, OutgoingPost.state != OutgoingState.DRAFT]
    if state_filter == "pending":
        conds.append(OutgoingPost.state.in_({OutgoingState.SCHEDULED, OutgoingState.SENDING}))
    elif state_filter == OutgoingState.CANCELLED:
        conds.append(OutgoingPost.state == OutgoingState.CANCELLED)
    elif state_filter == OutgoingState.FAILED:
        conds.append(OutgoingPost.state == OutgoingState.FAILED)
    elif state_filter == OutgoingState.SENT:
        conds.append(OutgoingPost.state == OutgoingState.SENT)
    elif state_filter == "everything":
        pass  # every non-draft state; the base condition already excludes drafts
    else:
        conds.append(
            OutgoingPost.state.in_(
                {
                    OutgoingState.SCHEDULED,
                    OutgoingState.SENDING,
                    OutgoingState.CANCELLED,
                    OutgoingState.FAILED,
                }
            )
        )
    q = (
        select(OutgoingPost)
        .where(and_(*conds))
        .order_by(OutgoingPost.scheduled_at.asc(), OutgoingPost.sequence.asc())
    )
    return list((await session.execute(q)).scalars().all())


async def get_scheduled(
    session: AsyncSession, user_id: uuid.UUID, op_id: uuid.UUID
) -> OutgoingPost | None:
    """Fetch a scheduled post by id, scoped to user_id.

    Drafts live in the same table and share the id space, so a draft id reaches
    the scheduled-post routes; they are excluded here so cancel/patch/send-now
    do not act on a row that has its own endpoints and no route to send to.
    """
    result = await session.execute(
        select(OutgoingPost).where(
            OutgoingPost.id == op_id,
            OutgoingPost.user_id == user_id,
            OutgoingPost.state != OutgoingState.DRAFT,
        )
    )
    return result.scalar_one_or_none()


async def cancel_scheduled(
    session: AsyncSession, user_id: uuid.UUID, op_id: uuid.UUID
) -> OutgoingPost:
    """Soft-cancel a scheduled post. 410 (locked) if state == sending.

    Sent / failed / cancelled posts can be re-cancelled (idempotent no-op),
    matching the UX expectation that cancel is always safe except mid-flight.
    """
    op = await get_scheduled(session, user_id, op_id)
    if op is None:
        raise ScheduledPostNotFoundError(op_id)
    if op.state == OutgoingState.SENDING:
        raise ScheduledPostLockedError(op_id)
    if op.state == OutgoingState.SCHEDULED:
        op.state = OutgoingState.CANCELLED
        op.cancellation_reason = CancellationReason.USER
        op.cancellation_detail = None
        op.updated_at = utcnow()
        await session.flush()
    return op


async def patch_scheduled(
    session: AsyncSession,
    user_id: uuid.UUID,
    op_id: uuid.UUID,
    *,
    content: str | None,
    scheduled_at: datetime | None,
    sequence: int | None,
    file_refs: list[str] | None,
    abort_on_thread_change: bool | None,
    thread_baseline: dict[str, Any] | None = None,
) -> OutgoingPost:
    op = await get_scheduled(session, user_id, op_id)
    if op is None:
        raise ScheduledPostNotFoundError(op_id)
    if op.state == OutgoingState.SENDING:
        raise ScheduledPostLockedError(op_id)
    if op.state in TERMINAL_STATES:
        raise ScheduledPostLockedError(op_id)

    if scheduled_at is not None:
        _validate_scheduled_at(scheduled_at)
        op.scheduled_at = _ensure_utc(scheduled_at)
    if content is not None:
        op.content = content
    if sequence is not None:
        op.sequence = sequence
    if abort_on_thread_change is not None:
        op.abort_on_thread_change = abort_on_thread_change
    if thread_baseline is not None:
        op.thread_baseline = thread_baseline
    if file_refs is not None:
        await _replace_files(session, op, file_refs, user_id)
    op.updated_at = utcnow()
    await session.flush()
    return op


async def schedule_now(session: AsyncSession, user_id: uuid.UUID, op_id: uuid.UUID) -> OutgoingPost:
    """Move scheduled_at into the past so the next tick picks it up immediately.

    Returns 410 (locked) if the row is already mid-send. Sent / failed /
    cancelled rows are returned unchanged (no-op) so the UI can be optimistic.
    """
    op = await get_scheduled(session, user_id, op_id)
    if op is None:
        raise ScheduledPostNotFoundError(op_id)
    if op.state == OutgoingState.SENDING:
        raise ScheduledPostLockedError(op_id)
    if op.state == OutgoingState.SCHEDULED:
        op.scheduled_at = utcnow() - timedelta(seconds=1)
        # An explicit "send now" outranks an edit dialog left open elsewhere, and
        # whatever was said in the conversation since.
        op.editing_until = None
        op.abort_on_thread_change = False
        op.thread_baseline = None
        op.updated_at = utcnow()
        await session.flush()
    return op


EDIT_HOLD = timedelta(seconds=120)


async def hold_for_edit(session: AsyncSession, user_id: uuid.UUID, op_id: uuid.UUID) -> None:
    """Keep the runner off a queued post for EDIT_HOLD; calling again renews it.

    410 (locked) once the post is sending or done: there is nothing left to edit.
    """
    op = await get_scheduled(session, user_id, op_id)
    if op is None:
        raise ScheduledPostNotFoundError(op_id)
    if op.state != OutgoingState.SCHEDULED:
        raise ScheduledPostLockedError(op_id)
    op.editing_until = utcnow() + EDIT_HOLD
    await session.flush()


async def release_edit_hold(session: AsyncSession, user_id: uuid.UUID, op_id: uuid.UUID) -> None:
    """Let the runner have the post again. Idempotent, in any state."""
    op = await get_scheduled(session, user_id, op_id)
    if op is None:
        raise ScheduledPostNotFoundError(op_id)
    op.editing_until = None
    await session.flush()


async def retry_now(session: AsyncSession, user_id: uuid.UUID, op_id: uuid.UUID) -> OutgoingPost:
    """Queue a failed or cancelled post again, due at the next tick.

    The same row goes back to `scheduled`, so it leaves Verzendproblemen and its
    attachments stay where they are. The thread-change guard is dropped: the
    baseline dates from the first schedule, and resending is the user's answer
    to whatever changed. 410 for a sent or mid-send row; a row still waiting is
    returned unchanged.
    """
    op = await get_scheduled(session, user_id, op_id)
    if op is None:
        raise ScheduledPostNotFoundError(op_id)
    if op.state in (OutgoingState.SENT, OutgoingState.SENDING):
        raise ScheduledPostLockedError(op_id)
    if op.state == OutgoingState.SCHEDULED:
        return op
    if op.card_id is None and (op.channel_id is None or op.account_id is None):
        raise ScheduledPostUnroutableError(op_id)
    op.state = OutgoingState.SCHEDULED
    op.scheduled_at = utcnow() - timedelta(seconds=1)
    op.sending_attempts = 0
    op.cancellation_reason = None
    op.cancellation_detail = None
    op.last_error = None
    op.abort_on_thread_change = False
    op.thread_baseline = None
    op.updated_at = utcnow()
    await session.flush()
    return op


async def dismiss(session: AsyncSession, user_id: uuid.UUID, op_id: uuid.UUID) -> None:
    """Remove one finished row, and the files nothing else still holds.

    The single-row "Gelezen, verberg": once a stopped message has been opened
    as a draft, its row has done its job. 409 (locked) for a row still waiting
    or sending.
    """
    op = await get_scheduled(session, user_id, op_id)
    if op is None:
        raise ScheduledPostNotFoundError(op_id)
    if op.state not in TERMINAL_STATES:
        raise ScheduledPostLockedError(op_id)
    refs = {f["ref"] for f in op.files or []}
    await session.delete(op)
    await session.flush()
    await _delete_orphan_refs(session, refs, user_id)


async def wipe_done(session: AsyncSession, user_id: uuid.UUID) -> int:
    """Remove all sent / cancelled / failed rows + their on-disk files.

    Returns the count of removed rows.
    """
    q = select(OutgoingPost).where(
        OutgoingPost.user_id == user_id,
        OutgoingPost.state.in_(TERMINAL_STATES),
    )
    rows = list((await session.execute(q)).scalars().all())
    refs_to_delete: set[str] = set()
    for op in rows:
        for f in op.files or []:
            refs_to_delete.add(f["ref"])
        await session.delete(op)
    await session.flush()
    # NOT unconditionally orphan: editing a scheduled post cancels the row and hangs the
    # same refs on the new draft, so a terminal row and a live one can point at the same
    # file. Deleting them here would wipe a bijlage the user is still writing with.
    # _delete_orphan_refs knows the rule; keep it in one place.
    await _delete_orphan_refs(session, refs_to_delete, user_id)
    return len(rows)


# ---------- Internal helpers ------------------------------------------------


async def _delete_orphan_refs(session: AsyncSession, refs: set[str], user_id: uuid.UUID) -> None:
    """Delete on-disk files for refs no longer attached to any active row."""
    if not refs:
        return
    # An "active" row is anything not in a terminal state (terminal rows get
    # wiped via wipe_done; until then their files stay on disk). Scoped to the
    # owner: refs are per-user-unique, so another tenant's rows can never hold
    # them - filtering by user_id makes that an explicit invariant, not a bet on
    # uuid collisions, and keeps the scan off every other tenant's rows.
    q = select(OutgoingPost).where(
        OutgoingPost.user_id == user_id,
        OutgoingPost.state.notin_(TERMINAL_STATES),
    )
    rows = list((await session.execute(q)).scalars().all())
    still_used: set[str] = set()
    for op in rows:
        for f in op.files or []:
            if f.get("ref") in refs:
                still_used.add(f["ref"])
    for ref in refs - still_used:
        outgoing_files.delete_ref(ref, user_id)


def _ensure_utc(dt: datetime) -> datetime:
    # Convert, not just tag: a non-UTC offset must not be stored as wall-clock UTC.
    return dt.astimezone(UTC)


# ---------- Upload-at-send-time (shared by the runner and the reply route) ---


class FileMissingOnDiskError(Exception):
    """A ref on a row no longer has bytes on disk when we try to send it."""


async def upload_files_to_mm(
    client: Any, channel_id: str, files: list[dict[str, Any]], user_id: uuid.UUID
) -> list[str]:
    """Upload each parked file to Mattermost, return the MM file_ids in order.

    Shared by the tick-loop and the immediate-reply route so both send an attachment
    the same way: read from disk, upload at send-time (this is why bytes are parked
    rather than pushed to MM at attach-time - it dodges MM's 7-day unattached-file
    expiry). The caller decides what to clean up afterwards; this only uploads.

    `mm_file_id` is memoised back onto the entry so a retry does not re-upload and
    create a duplicate in MM. The reply route's files are ephemeral, so it simply
    ignores that.
    """
    out: list[str] = []
    for entry in files:
        if entry.get("mm_file_id"):
            out.append(entry["mm_file_id"])
            continue
        ref = entry.get("ref")
        if not ref:
            continue
        try:
            name, content = outgoing_files.read_file_bytes(ref, user_id)
        except outgoing_files.FileNotFoundLocalError as exc:
            raise FileMissingOnDiskError(ref) from exc
        info = await client.upload_file(channel_id=channel_id, filename=name, content=content)
        entry["mm_file_id"] = info.id
        out.append(info.id)
    return out


# ---------- Read-side helpers (for serialization) --------------------------


def to_files_schema(op: OutgoingPost) -> list[OutgoingFileRef]:
    """Convert the on-disk JSON `files` to the API shape (drops mm_file_id)."""
    return [
        OutgoingFileRef(
            ref=f["ref"],
            name=f["name"],
            mime=f.get("mime", ""),
            size=f.get("size", 0),
        )
        for f in (op.files or [])
    ]


def to_card_summary(rows: list[OutgoingPost]) -> dict[str, Any]:
    """Aggregate card-level stats for the CardRead payload (badge data)."""
    has_draft = any(r.state == OutgoingState.DRAFT for r in rows)
    pending_count = sum(
        1 for r in rows if r.state in {OutgoingState.SCHEDULED, OutgoingState.SENDING}
    )
    next_at = None
    scheduled_ats = [
        t for r in rows if r.state == OutgoingState.SCHEDULED and (t := r.scheduled_at) is not None
    ]
    if scheduled_ats:
        next_at = min(scheduled_ats)
    return {
        "has_draft": has_draft,
        "scheduled_count": pending_count,
        "next_scheduled_at": next_at,
    }
