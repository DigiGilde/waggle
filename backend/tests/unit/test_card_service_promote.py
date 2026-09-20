"""Unit tests for card_service.promote_post.

Promoting is the one path that turns an unread Mattermost message into a card
the user means to keep. The conflict case carries the weight here: a post that
already has a card is *revived*, never left as it is. A no-op would leave a
completed card that sync skips forever while the post it names has just been
saved in Mattermost again, and the cleanup queue only revisits pending or
failed rows - so every repeat promote would strand another saved post.
"""

from __future__ import annotations

import uuid
from datetime import timedelta

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from waggle.config import get_settings
from waggle.crypto import encrypt_token
from waggle.models import Card, ConnectedAccount
from waggle.models.base import utcnow
from waggle.models.card import CardCleanupStatus, CardTrack
from waggle.services import card_service

POST = "p" * 26
CHANNEL = "c" * 26

REFS = {
    "post_id": POST,
    "channel_id": CHANNEL,
    "channel_name": "ontwikkeling",
    "permalink": "https://mm.example/rijk/pl/" + POST,
    "thread_root_id": POST,
}


@pytest.fixture
async def account(session: AsyncSession, user_id: uuid.UUID) -> ConnectedAccount:
    return await _account(session, user_id)


async def _account(
    session: AsyncSession, user_id: uuid.UUID, *, host: str = "mm.example"
) -> ConnectedAccount:
    row = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url=f"https://{host}/api/v4",
        token_encrypted=encrypt_token("tok", get_settings().secret_key.get_secret_value()),
        meta={"user_id": "m" * 26},
        status="ok",
    )
    session.add(row)
    await session.flush()
    return row


async def _promote(
    session: AsyncSession,
    user_id: uuid.UUID,
    account_id: uuid.UUID,
    *,
    track: CardTrack = CardTrack.TODO,
    stage: str | None = "backlog",
    bubble_up_at=None,
) -> tuple[Card, bool]:
    return await card_service.promote_post(
        session,
        user_id,
        account_id=account_id,
        post_id=POST,
        source_data=dict(REFS),
        thread_root_id=POST,
        track=track,
        stage=stage,
        bubble_up_at=bubble_up_at,
    )


async def test_promoting_to_the_task_list_creates_an_active_card(
    session: AsyncSession, user_id: uuid.UUID, account: ConnectedAccount
) -> None:
    card, created = await _promote(session, user_id, account.id, stage="doe-nu")

    assert created is True
    assert card.track == CardTrack.TODO
    assert card.completed_at is None
    assert card.started_at is not None
    assert card.source_data["permalink"].endswith(POST)
    assert card.thread_root_id == POST
    assert card.cleanup_status == CardCleanupStatus.NOT_APPLICABLE


async def test_the_backlog_stage_is_seen_but_not_started(
    session: AsyncSession, user_id: uuid.UUID, account: ConnectedAccount
) -> None:
    card, _created = await _promote(session, user_id, account.id, stage="backlog")

    assert card.started_at is None
    # Backlog is "seen, not started": without viewed_at the card reads as Nieuw.
    assert card.viewed_at is not None
    assert card.stage == "backlog"


async def test_a_bubble_up_time_is_carried_and_started_at_is_still_set(
    session: AsyncSession, user_id: uuid.UUID, account: ConnectedAccount
) -> None:
    """`bubble_up_at` rides along on a 'doe-nu' promote: started_at is set so
    the card surfaces at Doe nu, not Nieuw/Backlog, once the bubble passes."""
    bubble_at = utcnow() + timedelta(days=1)
    card, _created = await _promote(
        session, user_id, account.id, stage="doe-nu", bubble_up_at=bubble_at
    )

    assert card.bubble_up_at == bubble_at
    assert card.started_at is not None
    assert card.stage == "bubble-up"


async def test_promoting_to_the_reading_list_carries_no_stage(
    session: AsyncSession, user_id: uuid.UUID, account: ConnectedAccount
) -> None:
    card, _created = await _promote(
        session, user_id, account.id, track=CardTrack.READING_LIST, stage=None
    )

    assert card.track == CardTrack.READING_LIST
    assert card.started_at is None
    assert card.completed_at is None
    assert card.stage == "ongelezen"


async def test_a_repeat_promote_revives_the_completed_card_it_finds(
    session: AsyncSession, user_id: uuid.UUID, account: ConnectedAccount
) -> None:
    """The no-op alternative is the bug: the post is saved in Mattermost again
    by the caller, the completed card is skipped by sync forever, and the
    cleanup queue never revisits it."""
    first, _created = await _promote(session, user_id, account.id, stage="doe-nu")
    first.completed_at = utcnow()
    first.cleanup_status = CardCleanupStatus.SUCCEEDED
    first.cleanup_attempts = 3
    first.cleanup_last_error = "boom"
    first.cleanup_scheduled_at = utcnow()
    first.source_data = {**REFS, "auto_done_reason": "externally_unsaved"}
    await session.flush()

    again, created = await _promote(
        session, user_id, account.id, track=CardTrack.READING_LIST, stage=None
    )

    assert created is False
    assert again.id == first.id
    assert again.completed_at is None
    assert again.cleanup_status == CardCleanupStatus.NOT_APPLICABLE
    assert again.cleanup_attempts == 0
    assert again.cleanup_last_error is None
    assert again.cleanup_scheduled_at is None
    assert again.cleanup_undo_state is None
    # The reason sync wrote for auto-completing it is stale the moment the card
    # is active again.
    assert "auto_done_reason" not in again.source_data
    assert again.track == CardTrack.READING_LIST


async def test_promoting_an_active_card_moves_it_to_the_chosen_destination(
    session: AsyncSession, user_id: uuid.UUID, account: ConnectedAccount
) -> None:
    first, _created = await _promote(
        session, user_id, account.id, track=CardTrack.READING_LIST, stage=None
    )

    again, created = await _promote(session, user_id, account.id, stage="doe-nu")

    assert created is False
    assert again.id == first.id
    assert again.track == CardTrack.TODO
    assert again.started_at is not None


async def test_a_card_on_another_account_is_not_the_same_card(
    session: AsyncSession, user_id: uuid.UUID, account: ConnectedAccount
) -> None:
    """A 26-character post id is not unique across servers; the unique
    constraint is (source, account_id, source_id) for that reason."""
    first, _created = await _promote(session, user_id, account.id)

    other, created = await _promote(
        session, user_id, (await _account(session, user_id, host="mm2.example")).id
    )

    assert created is True
    assert other.id != first.id


async def test_a_new_card_lands_below_the_ones_already_there(
    session: AsyncSession, user_id: uuid.UUID, account: ConnectedAccount
) -> None:
    session.add(
        Card(
            user_id=user_id,
            account_id=account.id,
            source="mattermost",
            source_id="other-post",
            track=CardTrack.TODO,
            position=700,
            source_data={},
        )
    )
    await session.flush()

    card, _created = await _promote(session, user_id, account.id)

    assert card.position == 800


async def test_a_lost_insert_race_reads_the_winners_row(
    session: AsyncSession,
    user_id: uuid.UUID,
    account: ConnectedAccount,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Two promotes of one post at once: ux_cards_source_account settles it and
    the loser must return the row that won, not a 500."""
    winner, _created = await _promote(session, user_id, account.id)
    calls = {"n": 0}
    real = card_service._card_for_post

    async def blind_first(*args, **kwargs):
        calls["n"] += 1
        if calls["n"] == 1:
            return None
        return await real(*args, **kwargs)

    monkeypatch.setattr(card_service, "_card_for_post", blind_first)

    card, created = await _promote(session, user_id, account.id)

    assert created is False
    assert card.id == winner.id


async def test_an_integrity_error_with_no_row_behind_it_is_raised(
    session: AsyncSession,
    user_id: uuid.UUID,
    account: ConnectedAccount,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The conflict was not the unique constraint on this post, so there is no
    winner to fall back on and the error belongs to the caller."""
    from sqlalchemy.exc import IntegrityError

    async def never_finds(*args, **kwargs):
        return None

    async def refuse(*args, **kwargs):
        raise IntegrityError("insert", None, Exception("boom"))

    monkeypatch.setattr(card_service, "_card_for_post", never_finds)
    monkeypatch.setattr(AsyncSession, "flush", refuse)

    with pytest.raises(IntegrityError):
        await _promote(session, user_id, account.id)
