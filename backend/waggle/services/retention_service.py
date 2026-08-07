"""Age-based retention queries for outgoing posts and completed cards.

Sessions in, counts and freed attachment refs out. Nothing here touches
disk: the bytes are released by the caller after the delete has committed,
through outgoing_post_service._delete_orphan_refs, because a ref can still
be held by a live draft (editing a scheduled post cancels the row and hangs
its files on the new draft).

Drafts are never touched, at any age.
"""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..models import Card, OutgoingPost
from ..models.card import CardCleanupStatus
from ..models.outgoing_post import TERMINAL_STATES

# not_applicable (never owed one, or a queued unsave got cancelled) and
# succeeded (already confirmed) are the only states with nothing left to do.
NO_UNSAVE_OWED_STATES = frozenset({CardCleanupStatus.NOT_APPLICABLE, CardCleanupStatus.SUCCEEDED})


def _refs_of(files: list[dict] | None) -> set[str]:
    return {f["ref"] for f in (files or []) if f.get("ref")}


async def purge_finished_posts(
    session: AsyncSession, user_id: uuid.UUID, days: int, now: datetime, limit: int | None = None
) -> tuple[int, set[str]]:
    """Delete sent/cancelled/failed rows older than `days`.

    Returns (rows removed, refs the rows released). `limit` caps one call's
    batch; None is unbounded.
    """
    cutoff = now - timedelta(days=days)
    q = (
        select(OutgoingPost)
        .where(
            OutgoingPost.user_id == user_id,
            OutgoingPost.state.in_(TERMINAL_STATES),
            OutgoingPost.updated_at < cutoff,
        )
        .limit(limit)
    )
    rows = list((await session.execute(q)).scalars().all())
    refs: set[str] = set()
    for op in rows:
        refs |= _refs_of(op.files)
        await session.delete(op)
    await session.flush()
    return len(rows), refs


async def purge_completed_cards(
    session: AsyncSession, user_id: uuid.UUID, days: int, now: datetime, limit: int | None = None
) -> tuple[int, set[str]]:
    """Delete completed/read cards older than `days` that carry no note.

    Returns (rows removed, refs released by the outgoing posts that cascade
    away with them). `limit` caps one call's batch; None is unbounded.
    """
    cutoff = now - timedelta(days=days)
    # outgoing_posts.card_id cascades, so deleting a card takes every post on it
    # with it - a draft the user is still writing included. A card with any
    # non-terminal post is therefore not a candidate at all.
    has_live_post = (
        select(OutgoingPost.id)
        .where(
            OutgoingPost.card_id == Card.id,
            OutgoingPost.state.notin_(TERMINAL_STATES),
        )
        .exists()
    )
    q = select(Card).where(
        Card.user_id == user_id,
        Card.completed_at.isnot(None),
        Card.completed_at < cutoff,
        Card.cleanup_status.in_(NO_UNSAVE_OWED_STATES),
        ~has_live_post,
    )
    candidates = list((await session.execute(q)).scalars().all())
    # Trimming in Python rather than SQL: this set is already small. The batch
    # is capped after that filter, not in SQL: a noted card is never deletable,
    # so a SQL LIMIT could hand back the same spared rows on every sweep and
    # stall the purge behind them.
    rows = [c for c in candidates if not (c.notes or "").strip()][:limit]
    if not rows:
        return 0, set()

    card_ids = [c.id for c in rows]
    # Terminal-only as well: a live row's bytes must never be reported as freed,
    # even if one somehow slipped past the candidate guard above.
    files_q = select(OutgoingPost.files).where(
        OutgoingPost.user_id == user_id,
        OutgoingPost.card_id.in_(card_ids),
        OutgoingPost.state.in_(TERMINAL_STATES),
    )
    refs: set[str] = set()
    for files in (await session.execute(files_q)).scalars().all():
        refs |= _refs_of(files)

    for card in rows:
        await session.delete(card)
    await session.flush()
    return len(rows), refs
