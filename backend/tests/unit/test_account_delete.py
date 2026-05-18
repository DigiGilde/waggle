"""Unit tests for account_service.delete_user (DELETE /api/me backend)."""

from datetime import UTC, datetime

import pytest
from sqlalchemy import select

from waggle.models import (
    AuditEvent,
    Card,
    ConnectedAccount,
    OidcSession,
    OutgoingPost,
    SettingsRow,
    SyncLog,
    User,
)
from waggle.models.base import utcnow
from waggle.services import account_service


async def _make_user(session, oidc_sub: str, email: str) -> User:
    user = User(
        oidc_sub=oidc_sub,
        email=email,
        terms_accepted_at=utcnow(),
        terms_version=1,
    )
    session.add(user)
    await session.flush()
    return user


async def _seed_full_state(session, user: User) -> tuple[Card, OutgoingPost]:
    """Seed a card, account, settings, sync_log, oidc_session, outgoing_post,
    and an audit_event for the user."""
    now = datetime.now(UTC)
    card = Card(
        user_id=user.id,
        source="mattermost",
        source_id=f"post-{user.id}",
        track="inbox",
        position=100,
        started_at=now,
        source_data={"channel_id": "ch1"},
        created_at=now,
        updated_at=now,
    )
    session.add(card)
    session.add(
        ConnectedAccount(
            user_id=user.id,
            provider="mattermost",
            base_url="https://chat.example.com",
            token_encrypted=b"x" * 32,
            meta={},
            status="ok",
        )
    )
    session.add(SettingsRow(user_id=user.id))
    session.add(
        SyncLog(
            user_id=user.id,
            provider="mattermost",
            job_type="sync_poll",
            started_at=now,
            finished_at=now,
            status="success",
        )
    )
    session.add(
        OidcSession(
            user_id=user.id,
            refresh_token_encrypted=b"r" * 32,
            access_token_encrypted=b"a" * 32,
            id_token_encrypted=b"i" * 32,
            expires_at=now,
        )
    )
    await session.flush()
    post = OutgoingPost(
        user_id=user.id,
        card_id=card.id,
        state="draft",
        content="hi",
        files=[
            {"ref": "ref-aaa", "name": "a.png", "mime": "image/png", "size": 1},
            {"ref": "ref-bbb", "name": "b.pdf", "mime": "application/pdf", "size": 2},
        ],
    )
    session.add(post)
    session.add(
        AuditEvent(
            event_type="data_export",
            user_id=user.id,
            ip_hash="hashed-ip",
            detail_json={"encrypted": False},
            occurred_at=now,
        )
    )
    await session.flush()
    return card, post


@pytest.mark.asyncio
async def test_delete_user_returns_outgoing_file_refs(session) -> None:
    user = await _make_user(session, "sub-a", "a@example.com")
    await _seed_full_state(session, user)
    await session.commit()

    refs = await account_service.delete_user(session, user.id)

    assert sorted(refs) == ["ref-aaa", "ref-bbb"]


@pytest.mark.asyncio
async def test_delete_user_cascades_all_per_user_tables(session) -> None:
    user = await _make_user(session, "sub-a", "a@example.com")
    await _seed_full_state(session, user)
    await session.commit()

    await account_service.delete_user(session, user.id)
    await session.commit()

    # User row gone.
    assert (
        await session.execute(select(User).where(User.id == user.id))
    ).scalar_one_or_none() is None

    # All per-user data gone.
    for model, attr in [
        (Card, Card.user_id),
        (ConnectedAccount, ConnectedAccount.user_id),
        (SettingsRow, SettingsRow.user_id),
        (SyncLog, SyncLog.user_id),
        (OidcSession, OidcSession.user_id),
        (OutgoingPost, OutgoingPost.user_id),
    ]:
        rows = (await session.execute(select(model).where(attr == user.id))).scalars().all()
        assert list(rows) == [], f"{model.__name__} not cascaded"


@pytest.mark.asyncio
async def test_delete_user_audit_events_set_null_not_deleted(session) -> None:
    user = await _make_user(session, "sub-a", "a@example.com")
    await _seed_full_state(session, user)
    await session.commit()

    await account_service.delete_user(session, user.id)
    await session.commit()

    # AuditEvent rows survive but with user_id=NULL (system-trace).
    events = (
        (await session.execute(select(AuditEvent).where(AuditEvent.event_type == "data_export")))
        .scalars()
        .all()
    )
    assert len(events) == 1
    assert events[0].user_id is None
    # ip_hash is preserved for forensic trace.
    assert events[0].ip_hash == "hashed-ip"


@pytest.mark.asyncio
async def test_delete_user_does_not_touch_other_users(session) -> None:
    user_a = await _make_user(session, "sub-a", "a@example.com")
    user_b = await _make_user(session, "sub-b", "b@example.com")
    await _seed_full_state(session, user_a)
    await _seed_full_state(session, user_b)
    await session.commit()

    await account_service.delete_user(session, user_a.id)
    await session.commit()

    # User B intact.
    assert (
        await session.execute(select(User).where(User.id == user_b.id))
    ).scalar_one_or_none() is not None
    assert (
        len((await session.execute(select(Card).where(Card.user_id == user_b.id))).scalars().all())
        == 1
    )


@pytest.mark.asyncio
async def test_delete_user_returns_empty_list_when_user_missing(session) -> None:
    refs = await account_service.delete_user(session, "00000000-0000-0000-0000-000000000000")
    assert refs == []


@pytest.mark.asyncio
async def test_delete_user_skips_files_entries_without_ref(session) -> None:
    """Entries in OutgoingPost.files without a 'ref' key are silently skipped.

    Defensive branch: covers files where past versions stored entries with no
    ref (e.g. inline images, future schema variants).
    """
    user = await _make_user(session, "sub-noref", "noref@example.com")
    now = datetime.now(UTC)
    card = Card(
        user_id=user.id,
        source="mattermost",
        source_id="post-noref",
        track="inbox",
        position=100,
        started_at=now,
        source_data={"channel_id": "ch1"},
        created_at=now,
        updated_at=now,
    )
    session.add(card)
    await session.flush()
    session.add(
        OutgoingPost(
            user_id=user.id,
            card_id=card.id,
            state="draft",
            content="hi",
            files=[
                {"ref": "ref-keep", "name": "a.png"},
                {"name": "b.png"},  # missing ref
                "not-a-dict",  # not a dict at all
            ],
        )
    )
    await session.commit()

    refs = await account_service.delete_user(session, user.id)
    assert refs == ["ref-keep"]
