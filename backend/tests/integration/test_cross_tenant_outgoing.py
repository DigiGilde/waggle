"""The owner of an outgoing post is a database guarantee, not a convention.

The scheduled runner runs outside the request path, so it has no
`Depends(require_user)` guard rail. It builds its Mattermost client from the row's
own user_id and account_id. These constraints are what make that safe: a row cannot
point at another user's card, and it cannot be sent with another user's token.
"""

import pytest
from sqlalchemy.exc import IntegrityError

from waggle.models import Card, ConnectedAccount, OutgoingPost, User
from waggle.models.base import utcnow
from waggle.models.outgoing_post import STATE_SCHEDULED


async def _other_user(session) -> str:
    user = User(
        oidc_sub="other-sub",
        email="other@example.com",
        terms_accepted_at=utcnow(),
        terms_version=1,
    )
    session.add(user)
    await session.flush()
    return user.id


async def _account(session, owner_id: str, base_url: str) -> ConnectedAccount:
    account = ConnectedAccount(
        user_id=owner_id,
        provider="mattermost",
        base_url=base_url,
        token_encrypted=b"encrypted",
        meta={},
        status="ok",
    )
    session.add(account)
    await session.flush()
    return account


async def _card(session, owner_id: str, account_id: str, source_id: str) -> Card:
    card = Card(
        user_id=owner_id,
        account_id=account_id,
        source="mattermost",
        source_id=source_id,
        source_data={"channel_id": "chan1"},
    )
    session.add(card)
    await session.flush()
    return card


async def test_outgoing_post_cannot_point_at_another_users_card(session, user_id):
    """fk_outgoing_card_user: the row's card must belong to the row's owner."""
    other_id = await _other_user(session)
    other_account = await _account(session, other_id, "https://mm.example.com")
    other_card = await _card(session, other_id, other_account.id, "post-other")

    mine = await _account(session, user_id, "https://mine.example.com")

    session.add(
        OutgoingPost(
            user_id=user_id,
            card_id=other_card.id,  # someone else's card
            account_id=mine.id,
            state=STATE_SCHEDULED,
            content="hallo",
            scheduled_at=utcnow(),
        )
    )
    with pytest.raises(IntegrityError):
        await session.flush()
    await session.rollback()


async def test_outgoing_post_cannot_be_sent_with_another_users_account(session, user_id):
    """fk_outgoing_account_user: the token that sends a row belongs to its owner."""
    other_id = await _other_user(session)
    other_account = await _account(session, other_id, "https://mm.example.com")

    mine = await _account(session, user_id, "https://mine.example.com")
    my_card = await _card(session, user_id, mine.id, "post-mine")

    session.add(
        OutgoingPost(
            user_id=user_id,
            card_id=my_card.id,
            account_id=other_account.id,  # someone else's token
            state=STATE_SCHEDULED,
            content="hallo",
            scheduled_at=utcnow(),
        )
    )
    with pytest.raises(IntegrityError):
        await session.flush()
    await session.rollback()


async def test_own_card_and_own_account_is_accepted(session, user_id):
    """The happy path still works: the constraints do not block legitimate rows."""
    account = await _account(session, user_id, "https://mine.example.com")
    card = await _card(session, user_id, account.id, "post-mine")

    op = OutgoingPost(
        user_id=user_id,
        card_id=card.id,
        account_id=account.id,
        state=STATE_SCHEDULED,
        content="hallo",
        scheduled_at=utcnow(),
    )
    session.add(op)
    await session.flush()

    assert op.id is not None
