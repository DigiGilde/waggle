"""A Mattermost card leaving `completed` is saved in Mattermost again.

The invariant the sync loop needs is "an active card is a saved Mattermost
post", which says where the save belongs: at the moment a card *becomes*
active. Complete a card, let the cleanup unsave it, drag it back out of
Voltooid, and the two sides have quietly diverged - nothing crashes, because
sync exempts any card whose cleanup has ever been engaged, but Waggle now
shows work whose source side is gone.
"""

from __future__ import annotations

import uuid

import pytest
from sqlalchemy import select

from waggle.models import Card
from waggle.models.base import utcnow
from waggle.models.card import CardCleanupStatus, CardTrack

from .test_cards_from_post import C_OPEN, P_ROOT, FakeMM, _seed_account


@pytest.fixture
def mm(monkeypatch) -> FakeMM:
    fake = FakeMM()
    fake.install(monkeypatch)
    return fake


async def _completed_card(
    session,
    user_id: uuid.UUID,
    account_id: uuid.UUID,
    *,
    track: CardTrack = CardTrack.TODO,
    cleanup_status: CardCleanupStatus = CardCleanupStatus.SUCCEEDED,
) -> Card:
    """A card the cleanup already unsaved: completed in Waggle, gone from the
    Mattermost saved list."""
    card = Card(
        user_id=user_id,
        account_id=account_id,
        source="mattermost",
        source_id=P_ROOT,
        track=track,
        position=100,
        completed_at=utcnow(),
        cleanup_status=cleanup_status,
        source_data={"post_id": P_ROOT, "channel_id": C_OPEN},
    )
    session.add(card)
    await session.commit()
    return card


async def test_reopening_a_completed_card_saves_the_post_again(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    card = await _completed_card(session, user_id, acct.id)

    r = await logged_in_client.patch(f"/api/cards/{card.id}", json={"completed_at": None})

    assert r.status_code == 200, r.text
    assert r.json()["completed_at"] is None
    assert mm.saved == {P_ROOT}


async def test_reopening_twice_is_harmless(logged_in_client, session, user_id, mm):
    """Idempotent by construction: the save is a PUT of one preference, so a
    second one changes nothing on either side."""
    acct = await _seed_account(session, user_id)
    card = await _completed_card(session, user_id, acct.id)

    first = await logged_in_client.patch(f"/api/cards/{card.id}", json={"completed_at": None})
    second = await logged_in_client.patch(
        f"/api/cards/{card.id}", json={"completed_at": utcnow().isoformat()}
    )
    third = await logged_in_client.patch(f"/api/cards/{card.id}", json={"completed_at": None})

    assert [first.status_code, second.status_code, third.status_code] == [200, 200, 200]
    assert mm.calls.count("save_post") == 2
    assert mm.saved == {P_ROOT}


async def test_moving_a_read_item_back_to_the_task_list_saves_it_again(
    logged_in_client, session, user_id, mm
):
    """`track: todo` clears completed_at on a read reading-list item, which is
    the same resurrection by another route."""
    acct = await _seed_account(session, user_id)
    card = await _completed_card(session, user_id, acct.id, track=CardTrack.READING_LIST)

    r = await logged_in_client.patch(f"/api/cards/{card.id}", json={"track": "todo"})

    assert r.status_code == 200, r.text
    assert mm.saved == {P_ROOT}


async def test_a_card_that_was_never_completed_asks_mattermost_nothing(
    logged_in_client, session, user_id, mm
):
    """The hook fires on the transition, not on every patch: an ordinary drag
    must not cost a Mattermost round trip."""
    acct = await _seed_account(session, user_id)
    card = Card(
        user_id=user_id,
        account_id=acct.id,
        source="mattermost",
        source_id=P_ROOT,
        track=CardTrack.TODO,
        position=100,
        source_data={"post_id": P_ROOT},
    )
    session.add(card)
    await session.commit()

    r = await logged_in_client.patch(f"/api/cards/{card.id}", json={"position": 300})

    assert r.status_code == 200, r.text
    assert mm.calls == []


async def test_completing_a_card_does_not_save_it(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)
    card = Card(
        user_id=user_id,
        account_id=acct.id,
        source="mattermost",
        source_id=P_ROOT,
        track=CardTrack.TODO,
        position=100,
        source_data={"post_id": P_ROOT},
    )
    session.add(card)
    await session.commit()

    r = await logged_in_client.patch(
        f"/api/cards/{card.id}", json={"completed_at": utcnow().isoformat()}
    )

    assert r.status_code == 200, r.text
    assert not mm.called("save_post")


async def test_a_mattermost_failure_does_not_block_the_move(logged_in_client, session, user_id, mm):
    """The user dragged a card; that must land. The divergence is logged, and
    the next promote or sync cycle is what repairs it."""
    from waggle.integrations.mattermost import MattermostError

    acct = await _seed_account(session, user_id)
    card = await _completed_card(session, user_id, acct.id)
    mm.save_error = MattermostError("mattermost down", status_code=502)

    r = await logged_in_client.patch(f"/api/cards/{card.id}", json={"completed_at": None})

    assert r.status_code == 200, r.text
    assert r.json()["completed_at"] is None
    rows = (await session.execute(select(Card).where(Card.id == card.id))).scalars().all()
    assert rows[0].completed_at is None


async def test_a_card_without_an_account_still_reopens(logged_in_client, session, user_id, mm):
    """An unlinked server leaves account_id NULL; there is no token to save
    with, and the move must not 404 on that."""
    card = Card(
        user_id=user_id,
        account_id=None,
        source="mattermost",
        source_id=P_ROOT,
        track=CardTrack.TODO,
        position=100,
        completed_at=utcnow(),
        cleanup_status=CardCleanupStatus.SUCCEEDED,
        source_data={"post_id": P_ROOT},
    )
    session.add(card)
    await session.commit()

    r = await logged_in_client.patch(f"/api/cards/{card.id}", json={"completed_at": None})

    assert r.status_code == 200, r.text
    assert mm.calls == []
