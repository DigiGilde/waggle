"""Integration tests for POST /api/cards/{card_id}/{files,reply}."""

from unittest.mock import AsyncMock

import pytest
from httpx import AsyncClient

from waggle.config import get_settings
from waggle.crypto import encrypt_token
from waggle.integrations.mattermost import MMFileUploaded
from waggle.models import Card, ConnectedAccount


async def _seed_mm_account(session, user_id: str) -> ConnectedAccount:
    secret = get_settings().secret_key.get_secret_value()
    account = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url="https://mm.example/api/v4",
        token_encrypted=encrypt_token("valid-mm-token", secret),
        meta={"user_id": "u-me"},
        status="ok",
    )
    session.add(account)
    await session.commit()
    return account


async def _seed_card(session, user_id: str, account: ConnectedAccount | None = None) -> Card:
    c = Card(
        user_id=user_id,
        account_id=account.id if account is not None else None,
        source="mattermost",
        source_id="p-1",
        track="inbox",
        position=100,
        source_data={"channel_id": "chan-1", "message": "hi"},
    )
    session.add(c)
    await session.commit()
    await session.refresh(c)
    return c


@pytest.mark.asyncio
async def test_upload_file_requires_auth(client: AsyncClient, session, user_id):
    card = await _seed_card(session, user_id)
    r = await client.post(f"/api/cards/{card.id}/files", files={"file": ("x.png", b"px")})
    assert r.status_code == 401


@pytest.mark.asyncio
async def test_upload_file_happy_path(logged_in_client: AsyncClient, session, user_id, monkeypatch):
    account = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account)

    fake = AsyncMock(
        return_value=MMFileUploaded(
            id="file-xyz",
            name="x.png",
            mime_type="image/png",
            size=2,
        )
    )
    monkeypatch.setattr(
        "waggle.api.cards.MattermostClient.upload_file",
        fake,
        raising=True,
    )

    r = await logged_in_client.post(
        f"/api/cards/{card.id}/files",
        files={"file": ("x.png", b"px", "image/png")},
    )
    assert r.status_code == 201, r.text
    body = r.json()
    assert body == {"file_id": "file-xyz", "name": "x.png", "size": 2, "mime": "image/png"}
    fake.assert_awaited_once()


@pytest.mark.asyncio
async def test_upload_file_too_large_returns_413(
    logged_in_client: AsyncClient,
    session,
    user_id,
    monkeypatch,
):
    from waggle.integrations.mattermost import MattermostFileTooLargeError

    account = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account)
    monkeypatch.setattr(
        "waggle.api.cards.MattermostClient.upload_file",
        AsyncMock(side_effect=MattermostFileTooLargeError("too big")),
        raising=True,
    )

    r = await logged_in_client.post(
        f"/api/cards/{card.id}/files",
        files={"file": ("x.png", b"px", "image/png")},
    )
    assert r.status_code == 413
    assert "too big" in r.json().get("detail", "").lower()


@pytest.mark.asyncio
async def test_reply_happy_path_caches_thread_root(
    logged_in_client: AsyncClient,
    session,
    user_id,
    monkeypatch,
):
    account = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account)
    assert card.thread_root_id is None

    thread_fake = AsyncMock(
        return_value={
            "order": ["root-post", "p-1"],
            "posts": {
                "root-post": {"id": "root-post", "root_id": ""},
                "p-1": {"id": "p-1", "root_id": "root-post"},
            },
        }
    )
    monkeypatch.setattr(
        "waggle.api.cards.MattermostClient.get_thread",
        thread_fake,
        raising=True,
    )

    from waggle.integrations.mattermost import MMPost

    create_fake = AsyncMock(
        return_value=MMPost(
            id="post-new",
            channel_id="chan-1",
            user_id="u-1",
            message="hoi",
            create_at_ms=1700000000000,
            root_id="root-post",
        )
    )
    monkeypatch.setattr(
        "waggle.api.cards.MattermostClient.create_post",
        create_fake,
        raising=True,
    )

    r = await logged_in_client.post(
        f"/api/cards/{card.id}/reply",
        json={"message": "hoi", "file_ids": []},
    )
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["post_id"] == "post-new"

    # thread_root_id is cached on the card after first reply
    await session.refresh(card)
    assert card.thread_root_id == "root-post"

    # create_post called with resolved root_id
    create_fake.assert_awaited_once()
    kwargs = create_fake.await_args.kwargs
    assert kwargs["root_id"] == "root-post"
    assert kwargs["channel_id"] == "chan-1"
    assert kwargs["message"] == "hoi"


@pytest.mark.asyncio
async def test_reply_uses_cached_thread_root_id(
    logged_in_client: AsyncClient,
    session,
    user_id,
    monkeypatch,
):
    account = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account)
    card.thread_root_id = "cached-root"
    await session.commit()

    thread_fake = AsyncMock()  # should NOT be called
    from waggle.integrations.mattermost import MMPost

    create_fake = AsyncMock(
        return_value=MMPost(
            id="post-2",
            channel_id="chan-1",
            user_id="u-1",
            message="test",
            create_at_ms=1,
            root_id="cached-root",
        )
    )
    monkeypatch.setattr("waggle.api.cards.MattermostClient.get_thread", thread_fake, raising=True)
    monkeypatch.setattr("waggle.api.cards.MattermostClient.create_post", create_fake, raising=True)

    r = await logged_in_client.post(
        f"/api/cards/{card.id}/reply",
        json={"message": "test", "file_ids": []},
    )
    assert r.status_code == 201
    thread_fake.assert_not_awaited()
    assert create_fake.await_args.kwargs["root_id"] == "cached-root"


@pytest.mark.asyncio
async def test_reply_rejects_more_than_5_files(logged_in_client: AsyncClient, session, user_id):
    account = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account)
    r = await logged_in_client.post(
        f"/api/cards/{card.id}/reply",
        json={"message": "x", "file_ids": ["a", "b", "c", "d", "e", "f"]},
    )
    assert r.status_code == 400
    assert "5" in r.json().get("detail", "")


@pytest.mark.asyncio
async def test_reply_requires_auth(client: AsyncClient, session, user_id):
    card = await _seed_card(session, user_id)
    r = await client.post(
        f"/api/cards/{card.id}/reply",
        json={"message": "x", "file_ids": []},
    )
    assert r.status_code == 401
