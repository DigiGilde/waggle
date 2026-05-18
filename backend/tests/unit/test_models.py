"""Model tests -- insert/select roundtrip + unique-constraint behavior."""

import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from waggle.models import Card, ConnectedAccount, SettingsRow, SyncLog, User
from waggle.models.base import utcnow


async def _seed_user(session: AsyncSession, suffix: str = "1") -> User:
    user = User(
        oidc_sub=f"test-sub-{suffix}",
        email=f"user{suffix}@test.local",
        terms_accepted_at=utcnow(),
        terms_version=1,
    )
    session.add(user)
    await session.flush()
    return user


async def test_card_roundtrip_preserves_source_data(session: AsyncSession) -> None:
    user = await _seed_user(session)
    card = Card(
        user_id=user.id,
        source="mattermost",
        source_id="post-abc",
        track="inbox",
        position=100,
        source_data={"message": "hello", "channel_name": "dev", "nested": {"k": "v"}},
    )
    session.add(card)
    await session.commit()

    result = await session.execute(select(Card).where(Card.source_id == "post-abc"))
    fetched = result.scalar_one()
    assert fetched.source_data["message"] == "hello"
    assert fetched.source_data["nested"]["k"] == "v"
    assert fetched.track == "inbox"
    assert fetched.user_id == user.id


async def _seed_account(
    session: AsyncSession, user: User, base_url: str, suffix: str = "a"
) -> ConnectedAccount:
    acc = ConnectedAccount(
        user_id=user.id,
        provider="mattermost",
        base_url=base_url,
        token_encrypted=f"ciphertext-{suffix}".encode(),
        meta={},
    )
    session.add(acc)
    await session.flush()
    return acc


async def test_card_source_unique_constraint(session: AsyncSession) -> None:
    # Unique is over (source, account_id, source_id): the same MM post saved
    # twice from the SAME server collides.
    user = await _seed_user(session)
    acc = await _seed_account(session, user, "https://a.example.com")
    session.add(
        Card(
            user_id=user.id,
            account_id=acc.id,
            source="mattermost",
            source_id="post-1",
            track="inbox",
            position=100,
        )
    )
    await session.commit()
    session.add(
        Card(
            user_id=user.id,
            account_id=acc.id,
            source="mattermost",
            source_id="post-1",
            track="inbox",
            position=200,
        )
    )
    with pytest.raises(IntegrityError):
        await session.commit()


async def test_card_same_source_id_different_servers_allowed(session: AsyncSession) -> None:
    # Same MM post-id on TWO different servers must not collide - unique is
    # over (source, account_id, source_id), so distinct account_id is fine.
    user = await _seed_user(session)
    acc_a = await _seed_account(session, user, "https://a.example.com", "a")
    acc_b = await _seed_account(session, user, "https://b.example.com", "b")
    session.add(
        Card(
            user_id=user.id,
            account_id=acc_a.id,
            source="mattermost",
            source_id="x",
            track="inbox",
            position=100,
        )
    )
    session.add(
        Card(
            user_id=user.id,
            account_id=acc_b.id,
            source="mattermost",
            source_id="x",
            track="inbox",
            position=100,
        )
    )
    await session.commit()
    result = await session.execute(select(Card))
    assert len(result.scalars().all()) == 2


async def test_card_same_source_id_different_source_allowed(session: AsyncSession) -> None:
    # source column stays a string; unique is over (source, account_id, source_id).
    user = await _seed_user(session)
    acc = await _seed_account(session, user, "https://a.example.com")
    session.add(
        Card(
            user_id=user.id,
            account_id=acc.id,
            source="legacy",
            source_id="x",
            track="inbox",
            position=100,
        )
    )
    session.add(
        Card(
            user_id=user.id,
            account_id=acc.id,
            source="mattermost",
            source_id="x",
            track="inbox",
            position=100,
        )
    )
    await session.commit()
    result = await session.execute(select(Card))
    assert len(result.scalars().all()) == 2


async def test_connected_account_unique_provider_base_url_per_user(
    session: AsyncSession,
) -> None:
    # Unique is over (provider, base_url, user_id): same server twice collides.
    user = await _seed_user(session)
    session.add(
        ConnectedAccount(
            user_id=user.id,
            provider="mattermost",
            base_url="https://chat.example.com",
            token_encrypted=b"ciphertext-1",
            meta={},
        )
    )
    await session.commit()
    session.add(
        ConnectedAccount(
            user_id=user.id,
            provider="mattermost",
            base_url="https://chat.example.com",
            token_encrypted=b"ciphertext-2",
            meta={},
        )
    )
    with pytest.raises(IntegrityError):
        await session.commit()


async def test_connected_account_multiple_servers_same_user_allowed(
    session: AsyncSession,
) -> None:
    # Core multi-server case: same user + provider, DIFFERENT base_url is OK.
    user = await _seed_user(session)
    session.add(
        ConnectedAccount(
            user_id=user.id,
            provider="mattermost",
            base_url="https://work.example.com",
            token_encrypted=b"token-1",
            meta={},
        )
    )
    session.add(
        ConnectedAccount(
            user_id=user.id,
            provider="mattermost",
            base_url="https://hobby.example.com",
            token_encrypted=b"token-2",
            meta={},
        )
    )
    await session.commit()
    result = await session.execute(select(ConnectedAccount))
    assert len(result.scalars().all()) == 2


async def test_connected_account_same_provider_different_users_allowed(
    session: AsyncSession,
) -> None:
    user1 = await _seed_user(session, "ca1")
    user2 = await _seed_user(session, "ca2")
    session.add(
        ConnectedAccount(
            user_id=user1.id,
            provider="mattermost",
            base_url="https://chat.example.com",
            token_encrypted=b"token-1",
            meta={},
        )
    )
    session.add(
        ConnectedAccount(
            user_id=user2.id,
            provider="mattermost",
            base_url="https://chat.example.com",
            token_encrypted=b"token-2",
            meta={},
        )
    )
    await session.commit()
    result = await session.execute(select(ConnectedAccount))
    assert len(result.scalars().all()) == 2


async def test_settings_row_for_user(session: AsyncSession) -> None:
    user = await _seed_user(session)
    session.add(SettingsRow(user_id=user.id, sync_interval_seconds=300, theme="system"))
    await session.commit()
    result = await session.execute(select(SettingsRow).where(SettingsRow.user_id == user.id))
    row = result.scalar_one()
    assert row.sync_interval_seconds == 300
    assert row.theme == "system"
    assert row.user_id == user.id


async def test_sync_log_autoincrement(session: AsyncSession) -> None:
    user = await _seed_user(session)
    session.add_all(
        [
            SyncLog(user_id=user.id, provider="mattermost", job_type="sync_poll", status="success"),
            SyncLog(
                user_id=user.id, provider="mattermost", job_type="unsave_retry", status="success"
            ),
        ]
    )
    await session.commit()
    result = await session.execute(select(SyncLog).order_by(SyncLog.id))
    rows = result.scalars().all()
    assert len(rows) == 2
    assert rows[0].id < rows[1].id


async def test_card_thread_root_id_defaults_to_none(session: AsyncSession) -> None:
    user = await _seed_user(session)
    c = Card(user_id=user.id, source="mattermost", source_id="p-1", track="inbox", position=100)
    session.add(c)
    await session.commit()
    await session.refresh(c)
    assert c.thread_root_id is None
