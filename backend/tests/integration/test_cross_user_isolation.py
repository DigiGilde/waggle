"""Cross-user isolation tests for tenant tables.

Phase 1 has only one synthetic dev-user, but the user_id-FK and per-user
service signatures must already prevent cross-user data leaks. These tests
create two distinct users at the service layer and verify each can only
see and mutate their own data.

In Phase 2 (real OIDC users) these tests serve as the regression net.
"""

import os

import pytest
import pytest_asyncio
from sqlalchemy import select

from waggle.crypto import encrypt_token
from waggle.models import AuditEvent, Card, ConnectedAccount, OutgoingPost, SyncLog, User
from waggle.models.audit_event import AuditEventType
from waggle.models.base import utcnow
from waggle.models.outgoing_post import OutgoingState
from waggle.services import account_service, audit_service, card_service, settings_service
from waggle.services import outgoing_post_service as op_service


@pytest_asyncio.fixture
async def alice(session) -> User:
    user = User(
        oidc_sub="alice-test",
        email="alice@example.com",
        terms_accepted_at=utcnow(),
        terms_version=1,
    )
    session.add(user)
    await session.flush()
    return user


@pytest_asyncio.fixture
async def bob(session) -> User:
    user = User(
        oidc_sub="bob-test",
        email="bob@example.com",
        terms_accepted_at=utcnow(),
        terms_version=1,
    )
    session.add(user)
    await session.flush()
    return user


# ---------------------------------------------------------------------------
# Cards
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_list_cards_returns_only_own_cards(session, alice, bob):
    """alice sees only alice's cards; bob sees only bob's."""
    session.add(Card(user_id=alice.id, source="mattermost", source_id="post-a1"))
    session.add(Card(user_id=alice.id, source="mattermost", source_id="post-a2"))
    session.add(Card(user_id=bob.id, source="mattermost", source_id="post-b1"))
    await session.flush()

    alice_cards, _, _ = await card_service.list_cards(session, alice.id)
    assert {c.source_id for c in alice_cards} == {"post-a1", "post-a2"}

    bob_cards, _, _ = await card_service.list_cards(session, bob.id)
    assert {c.source_id for c in bob_cards} == {"post-b1"}


@pytest.mark.asyncio
async def test_get_card_returns_none_for_other_users_card(session, alice, bob):
    """alice's get_card with bob's card_id returns None (not 403, not the card)."""
    bob_card = Card(user_id=bob.id, source="mattermost", source_id="post-b1")
    session.add(bob_card)
    await session.flush()

    result = await card_service.get_card(session, alice.id, bob_card.id)
    assert result is None, "alice should not see bob's card"


@pytest.mark.asyncio
async def test_patch_card_cannot_modify_other_users_card(session, alice, bob):
    """alice's patch_card with bob's card_id leaves bob's card unchanged."""
    bob_card = Card(user_id=bob.id, source="mattermost", source_id="post-b1", notes="original")
    session.add(bob_card)
    await session.flush()

    # alice tries to patch bob's card via card_id
    result = await card_service.patch_card(session, alice.id, bob_card.id, new_track="reading_list")
    assert result is None

    # Verify bob's card is unchanged
    refetched = await card_service.get_card(session, bob.id, bob_card.id)
    assert refetched is not None
    assert refetched.track == "inbox", "bob's card should be unchanged"


@pytest.mark.asyncio
async def test_renumber_only_affects_own_user(session, alice, bob):
    """renumber_column_if_needed only touches the calling user's cards."""
    # Both users get packed cards (gap=1 triggers renumber)
    for i in range(3):
        session.add(
            Card(
                user_id=alice.id,
                source="mattermost",
                source_id=f"a-{i}",
                track="inbox",
                position=100 + i,
            )
        )
        session.add(
            Card(
                user_id=bob.id,
                source="mattermost",
                source_id=f"b-{i}",
                track="inbox",
                position=100 + i,
            )
        )
    await session.flush()

    # alice triggers renumber
    await card_service.renumber_column_if_needed(session, alice.id, "inbox")

    # alice's cards renumbered to 100, 200, 300
    alice_q = (
        select(Card).where(Card.user_id == alice.id, Card.track == "inbox").order_by(Card.position)
    )
    alice_positions = [c.position for c in (await session.execute(alice_q)).scalars().all()]
    assert alice_positions == [100, 200, 300]

    # bob's cards still at 100, 101, 102
    bob_q = (
        select(Card).where(Card.user_id == bob.id, Card.track == "inbox").order_by(Card.position)
    )
    bob_positions = [c.position for c in (await session.execute(bob_q)).scalars().all()]
    assert bob_positions == [100, 101, 102], "bob's cards should be unaffected"


# ---------------------------------------------------------------------------
# Accounts
# ---------------------------------------------------------------------------


def _make_account(user_id: str) -> ConnectedAccount:
    secret = os.environ["WAGGLE_SECRET_KEY"]
    return ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url="https://mattermost.example.com",
        token_encrypted=encrypt_token("tok-placeholder-12345", secret),
        meta={"user_id": "mm-uid"},
        status="ok",
    )


@pytest.mark.asyncio
async def test_get_account_is_per_user(session, alice, bob):
    """get_accounts_for_provider scopes by user_id - alice cannot see bob's account."""
    session.add(_make_account(bob.id))
    await session.flush()

    # alice has no account
    alice_accs = await account_service.get_accounts_for_provider(session, alice.id, "mattermost")
    assert alice_accs == []

    # bob has his account
    bob_accs = await account_service.get_accounts_for_provider(session, bob.id, "mattermost")
    assert len(bob_accs) == 1
    assert bob_accs[0].user_id == bob.id


@pytest.mark.asyncio
async def test_list_due_accounts_is_system_scope(session, alice, bob):
    """list_due_accounts is intentionally NOT user-scoped.

    It returns ALL due accounts across all users because the sync-tick-loop
    is a system-level process. Both alice's and bob's accounts should appear.
    """
    session.add(_make_account(alice.id))
    session.add(_make_account(bob.id))
    await session.flush()

    due = await account_service.list_due_accounts(session)
    owner_ids = {a.user_id for a in due}
    assert alice.id in owner_ids, "alice's account should be due"
    assert bob.id in owner_ids, "bob's account should be due"


@pytest.mark.asyncio
async def test_delete_account_cannot_delete_other_users_account(session, alice, bob):
    """alice's delete_account_by_id cannot remove bob's account.

    delete_account_by_id is user-scoped: passing bob's account id with
    alice's user_id must not match any row, so nothing is deleted.
    """
    bob_account = _make_account(bob.id)
    session.add(bob_account)
    await session.flush()

    # alice tries to delete bob's account by its id (scoped to alice.id)
    deleted, _refs = await account_service.delete_account_by_id(session, alice.id, bob_account.id)
    assert deleted is False, "alice should not be able to delete bob's account"

    # bob's account still present
    bob_accs = await account_service.get_accounts_for_provider(session, bob.id, "mattermost")
    assert len(bob_accs) == 1


# ---------------------------------------------------------------------------
# Settings
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_settings_are_per_user(session, alice, bob):
    """Each user gets a separate settings row; changes are isolated."""
    await settings_service.update_settings(session, alice.id, theme="dark")
    await settings_service.update_settings(session, bob.id, theme="light")

    alice_settings = await settings_service.get_settings_row(session, alice.id)
    bob_settings = await settings_service.get_settings_row(session, bob.id)

    assert alice_settings.theme == "dark"
    assert bob_settings.theme == "light"
    assert alice_settings.user_id == alice.id
    assert bob_settings.user_id == bob.id

    # Confirm they are distinct rows (user_id is the PK for settings)
    assert alice_settings.user_id != bob_settings.user_id


# ---------------------------------------------------------------------------
# Audit events
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_audit_events_carry_per_user_id(session, alice, bob):
    """Audit events emitted for alice have alice's user_id; bob's have bob's."""
    await audit_service.emit_event(session, AuditEventType.DATA_EXPORT, user_id=alice.id)
    await audit_service.emit_event(session, AuditEventType.DATA_EXPORT, user_id=bob.id)
    await session.flush()

    alice_events = (
        (await session.execute(select(AuditEvent).where(AuditEvent.user_id == alice.id)))
        .scalars()
        .all()
    )
    bob_events = (
        (await session.execute(select(AuditEvent).where(AuditEvent.user_id == bob.id)))
        .scalars()
        .all()
    )

    assert len(alice_events) == 1
    assert len(bob_events) == 1
    assert alice_events[0].user_id == alice.id
    assert bob_events[0].user_id == bob.id


# ---------------------------------------------------------------------------
# Outgoing posts (drafts)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_get_draft_is_per_user(session, alice, bob):
    """get_draft is scoped to user_id - alice cannot see bob's draft."""
    # Create a card for bob and a draft on it
    bob_card = Card(user_id=bob.id, source="mattermost", source_id="post-b1")
    session.add(bob_card)
    await session.flush()

    # Manually insert a draft row for bob (bypassing file-ref validation)
    session.add(
        OutgoingPost(
            user_id=bob.id,
            card_id=bob_card.id,
            state=OutgoingState.DRAFT,
            content="bob's draft",
            files=[],
        )
    )
    await session.flush()

    # alice queries get_draft for bob's card_id
    alice_result = await op_service.get_draft(session, alice.id, bob_card.id)
    assert alice_result is None, "alice should not see bob's draft"

    # bob can see his own draft
    bob_result = await op_service.get_draft(session, bob.id, bob_card.id)
    assert bob_result is not None
    assert bob_result.content == "bob's draft"


@pytest.mark.asyncio
async def test_list_all_scheduled_is_per_user(session, alice, bob):
    """list_all_scheduled returns only the calling user's posts."""
    from datetime import timedelta

    alice_card = Card(user_id=alice.id, source="mattermost", source_id="post-a1")
    bob_card = Card(user_id=bob.id, source="mattermost", source_id="post-b1")
    session.add(alice_card)
    session.add(bob_card)
    await session.flush()

    future = utcnow() + timedelta(hours=2)

    session.add(
        OutgoingPost(
            user_id=alice.id,
            card_id=alice_card.id,
            state=OutgoingState.SCHEDULED,
            content="alice's post",
            scheduled_at=future,
        )
    )
    session.add(
        OutgoingPost(
            user_id=bob.id,
            card_id=bob_card.id,
            state=OutgoingState.SCHEDULED,
            content="bob's post",
            scheduled_at=future,
        )
    )
    await session.flush()

    alice_posts = await op_service.list_all_scheduled(session, alice.id, state_filter=None)
    bob_posts = await op_service.list_all_scheduled(session, bob.id, state_filter=None)

    assert len(alice_posts) == 1
    assert alice_posts[0].content == "alice's post"
    assert len(bob_posts) == 1
    assert bob_posts[0].content == "bob's post"


# ---------------------------------------------------------------------------
# SyncLog
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_sync_logs_are_per_user(session, alice, bob):
    """SyncLog rows carry user_id and queries against them respect it."""
    session.add(
        SyncLog(
            user_id=alice.id,
            provider="mattermost",
            job_type="sync_poll",
            status="success",
        )
    )
    session.add(
        SyncLog(
            user_id=bob.id,
            provider="mattermost",
            job_type="sync_poll",
            status="error",
            error_message="timeout",
        )
    )
    await session.flush()

    alice_logs = (
        (await session.execute(select(SyncLog).where(SyncLog.user_id == alice.id))).scalars().all()
    )
    bob_logs = (
        (await session.execute(select(SyncLog).where(SyncLog.user_id == bob.id))).scalars().all()
    )

    assert len(alice_logs) == 1
    assert alice_logs[0].status == "success"
    assert len(bob_logs) == 1
    assert bob_logs[0].status == "error"
