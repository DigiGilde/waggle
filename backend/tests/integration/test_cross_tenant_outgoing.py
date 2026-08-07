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
from waggle.models.outgoing_post import OutgoingState

_CHAN = "channelaaaaaaaaaaaaaaaaaaaa"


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
            state=OutgoingState.SCHEDULED,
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
            state=OutgoingState.SCHEDULED,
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
        state=OutgoingState.SCHEDULED,
        content="hallo",
        scheduled_at=utcnow(),
    )
    session.add(op)
    await session.flush()

    assert op.id is not None


# --- The new-message invariant (ck_outgoing_sendable_has_route) --------------


async def test_scheduled_new_message_row_without_a_route_is_rejected(session, user_id):
    """A scheduled row with no card and no (channel + account) violates the check."""
    session.add(
        OutgoingPost(
            user_id=user_id,
            card_id=None,
            account_id=None,
            channel_id=None,
            state=OutgoingState.SCHEDULED,
            content="hallo",
            scheduled_at=utcnow(),
        )
    )
    with pytest.raises(IntegrityError):
        await session.flush()
    await session.rollback()


async def test_scheduled_new_message_row_with_channel_and_account_is_accepted(session, user_id):
    account = await _account(session, user_id, "https://mine.example.com")
    op = OutgoingPost(
        user_id=user_id,
        card_id=None,
        account_id=account.id,
        channel_id=_CHAN,
        channel_type="O",
        state=OutgoingState.SCHEDULED,
        content="hallo",
        scheduled_at=utcnow(),
    )
    session.add(op)
    await session.flush()
    assert op.id is not None


async def test_new_message_draft_needs_no_route(session, user_id):
    """A draft is exempt: compose-first means the target is chosen later."""
    op = OutgoingPost(user_id=user_id, card_id=None, state=OutgoingState.DRAFT, content="wip")
    session.add(op)
    await session.flush()
    assert op.id is not None


async def test_failed_new_message_row_needs_no_route(session, user_id):
    """A terminal row is exempt - this is the unroutable import-as-failed path."""
    op = OutgoingPost(
        user_id=user_id,
        card_id=None,
        account_id=None,
        channel_id=_CHAN,
        state=OutgoingState.FAILED,
        content="hallo",
        cancellation_detail="geen Mattermost-account gekoppeld",
    )
    session.add(op)
    await session.flush()
    assert op.id is not None


# --- Idempotency is now per-user (ux_outgoing_idempotency) -----------------


async def test_same_idempotency_key_for_one_user_is_rejected(session, user_id):
    account = await _account(session, user_id, "https://mine.example.com")
    for _ in range(2):
        session.add(
            OutgoingPost(
                user_id=user_id,
                card_id=None,
                account_id=account.id,
                channel_id=_CHAN,
                state=OutgoingState.SCHEDULED,
                content="hallo",
                scheduled_at=utcnow(),
                idempotency_key="dup-key",
            )
        )
    with pytest.raises(IntegrityError):
        await session.flush()
    await session.rollback()


async def test_same_idempotency_key_across_users_is_allowed(session, user_id):
    mine = await _account(session, user_id, "https://mine.example.com")
    other_id = await _other_user(session)
    theirs = await _account(session, other_id, "https://other.example.com")
    session.add(
        OutgoingPost(
            user_id=user_id,
            account_id=mine.id,
            channel_id=_CHAN,
            state=OutgoingState.SCHEDULED,
            content="a",
            scheduled_at=utcnow(),
            idempotency_key="shared",
        )
    )
    session.add(
        OutgoingPost(
            user_id=other_id,
            account_id=theirs.id,
            channel_id=_CHAN,
            state=OutgoingState.SCHEDULED,
            content="b",
            scheduled_at=utcnow(),
            idempotency_key="shared",
        )
    )
    await session.flush()  # no IntegrityError - the key is scoped to the user


# --- Multiple new-message drafts per user are allowed ------------------------
# (ux_outgoing_one_new_message_draft was dropped: id-based drafts, not a singleton)


async def test_two_new_message_drafts_for_one_user_coexist(session, user_id):
    op1 = OutgoingPost(user_id=user_id, card_id=None, state=OutgoingState.DRAFT, content="a")
    op2 = OutgoingPost(user_id=user_id, card_id=None, state=OutgoingState.DRAFT, content="b")
    session.add(op1)
    session.add(op2)
    await session.flush()  # no IntegrityError - the singleton unique index was dropped
    assert op1.id is not None
    assert op2.id is not None
    assert op1.id != op2.id


async def test_a_card_draft_and_a_new_message_draft_coexist(session, user_id):
    account = await _account(session, user_id, "https://mine.example.com")
    card = await _card(session, user_id, account.id, "post-mine")
    session.add(
        OutgoingPost(user_id=user_id, card_id=card.id, state=OutgoingState.DRAFT, content="a")
    )
    session.add(OutgoingPost(user_id=user_id, card_id=None, state=OutgoingState.DRAFT, content="b"))
    await session.flush()  # the partial index only covers card_id IS NULL
