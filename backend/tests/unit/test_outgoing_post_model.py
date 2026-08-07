"""OutgoingPost model + unique-draft-per-card index."""

import pytest
from sqlalchemy.exc import IntegrityError

from waggle.models import Card, OutgoingPost, User
from waggle.models.base import utcnow
from waggle.models.outgoing_post import (
    CancellationReason,
    OutgoingState,
)

_user_counter = 0


async def _seed_user(session) -> User:
    global _user_counter
    _user_counter += 1
    user = User(
        oidc_sub=f"op-test-sub-{_user_counter}",
        email=f"op{_user_counter}@test.local",
        terms_accepted_at=utcnow(),
        terms_version=1,
    )
    session.add(user)
    await session.flush()
    return user


async def _seed_card(session) -> Card:
    user = await _seed_user(session)
    c = Card(
        user_id=user.id,
        source="mattermost",
        source_id=f"p-{id(session)}-{_user_counter}",
        track="inbox",
        position=100,
        source_data={"channel_id": "chan-1", "message": "hi"},
    )
    session.add(c)
    await session.commit()
    await session.refresh(c)
    return c


@pytest.mark.asyncio
async def test_create_draft_default_state(session):
    card = await _seed_card(session)
    op = OutgoingPost(card_id=card.id, user_id=card.user_id, content="hello")
    session.add(op)
    await session.commit()
    await session.refresh(op)
    assert op.state == OutgoingState.DRAFT
    assert op.scheduled_at is None
    assert op.sequence == 0
    assert op.files == []
    assert op.sending_attempts == 0
    assert op.id is not None
    assert op.user_id == card.user_id


@pytest.mark.asyncio
async def test_unique_draft_per_card_index(session):
    card = await _seed_card(session)
    session.add(
        OutgoingPost(card_id=card.id, user_id=card.user_id, state=OutgoingState.DRAFT, content="a")
    )
    await session.commit()

    # Adding a second draft for the same card violates the partial unique index.
    session.add(
        OutgoingPost(card_id=card.id, user_id=card.user_id, state=OutgoingState.DRAFT, content="b")
    )
    with pytest.raises(IntegrityError):
        await session.commit()
    await session.rollback()


@pytest.mark.asyncio
async def test_multiple_scheduled_per_card_allowed(session):
    """No unique constraint on scheduled state - several scheduled posts on
    the same card are required for the multi-per-card UX (sequence ordering)."""
    from datetime import UTC, datetime, timedelta

    card = await _seed_card(session)
    soon = datetime.now(UTC) + timedelta(hours=1)
    for seq in (0, 1, 2):
        session.add(
            OutgoingPost(
                card_id=card.id,
                user_id=card.user_id,
                state=OutgoingState.SCHEDULED,
                content=f"msg {seq}",
                scheduled_at=soon,
                sequence=seq,
            )
        )
    await session.commit()


@pytest.mark.asyncio
async def test_idempotency_key_dedupe(session):
    """Same (card_id, idempotency_key) pair must be unique to dedupe POST retries."""
    card = await _seed_card(session)
    session.add(
        OutgoingPost(
            card_id=card.id,
            user_id=card.user_id,
            state=OutgoingState.SCHEDULED,
            content="x",
            idempotency_key="k1",
        )
    )
    await session.commit()

    session.add(
        OutgoingPost(
            card_id=card.id,
            user_id=card.user_id,
            state=OutgoingState.SCHEDULED,
            content="dup",
            idempotency_key="k1",
        )
    )
    with pytest.raises(IntegrityError):
        await session.commit()
    await session.rollback()


@pytest.mark.asyncio
async def test_cancelled_with_reason(session):
    card = await _seed_card(session)
    op = OutgoingPost(
        card_id=card.id,
        user_id=card.user_id,
        state=OutgoingState.SCHEDULED,
        content="x",
    )
    session.add(op)
    await session.commit()

    op.state = "cancelled"
    op.cancellation_reason = CancellationReason.USER
    op.cancellation_detail = "user clicked cancel"
    await session.commit()
    await session.refresh(op)
    assert op.cancellation_reason == CancellationReason.USER


@pytest.mark.asyncio
async def test_card_cascade_delete_removes_outgoing(session):
    card = await _seed_card(session)
    session.add(OutgoingPost(card_id=card.id, user_id=card.user_id, content="x"))
    session.add(
        OutgoingPost(card_id=card.id, user_id=card.user_id, state=OutgoingState.SENT, content="y")
    )
    await session.commit()

    await session.delete(card)
    await session.commit()

    from sqlalchemy import select

    result = await session.execute(select(OutgoingPost).where(OutgoingPost.card_id == card.id))
    assert result.scalars().all() == []
