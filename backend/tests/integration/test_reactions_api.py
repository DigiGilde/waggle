"""Integration tests for /api/cards/{card_id}/reactions/*."""

from unittest.mock import AsyncMock

import pytest
from httpx import AsyncClient

from waggle.integrations.mattermost import MMUser
from waggle.models import Card, ConnectedAccount


async def _seed_card(session, user_id: str, *, account_id: str | None = None) -> Card:
    c = Card(
        user_id=user_id,
        account_id=account_id,
        source="mattermost",
        source_id="p-1",
        track="inbox",
        position=100,
        source_data={"channel_id": "chan-1"},
    )
    session.add(c)
    await session.commit()
    await session.refresh(c)
    return c


async def _seed_mm_account(session, user_id: str) -> ConnectedAccount:
    from waggle.config import get_settings
    from waggle.crypto import encrypt_token

    secret = get_settings().secret_key.get_secret_value()
    acct = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url="https://mm.example.org/api/v4",
        status="ok",
        token_encrypted=encrypt_token("test-token", secret),
        meta={"user_id": "me-user"},
    )
    session.add(acct)
    await session.commit()
    return acct


def _mock_post(channel_id: str = "chan-1"):
    return {"id": "p-2", "channel_id": channel_id, "user_id": "u-a", "message": "x"}


@pytest.mark.asyncio
async def test_add_reaction_happy_path(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)

    monkeypatch.setattr(
        "waggle.api.reactions.MattermostClient.get_post",
        AsyncMock(return_value=_mock_post("chan-1")),
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.api.reactions.MattermostClient.verify_token",
        AsyncMock(return_value=MMUser(id="me-user", username="me", display_name="Me")),
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.api.reactions.MattermostClient.add_reaction",
        AsyncMock(return_value=None),
        raising=True,
    )

    r = await logged_in_client.post(
        f"/api/cards/{card.id}/reactions/p-2",
        json={"emoji": "thumbsup"},
    )
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["emoji"] == "thumbsup"


@pytest.mark.asyncio
async def test_add_reaction_on_post_in_another_channel_returns_403(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    monkeypatch.setattr(
        "waggle.api.reactions.MattermostClient.get_post",
        AsyncMock(return_value=_mock_post("chan-elsewhere")),
        raising=True,
    )

    r = await logged_in_client.post(
        f"/api/cards/{card.id}/reactions/p-2", json={"emoji": "thumbsup"}
    )

    assert r.status_code == 403


@pytest.mark.asyncio
async def test_remove_reaction_on_post_in_another_channel_returns_403(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    monkeypatch.setattr(
        "waggle.api.reactions.MattermostClient.get_post",
        AsyncMock(return_value=_mock_post("chan-elsewhere")),
        raising=True,
    )

    r = await logged_in_client.delete(f"/api/cards/{card.id}/reactions/p-2/thumbsup")

    assert r.status_code == 403


@pytest.mark.asyncio
async def test_add_reaction_when_card_has_no_channel_id_returns_403(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = Card(
        user_id=user_id,
        account_id=acct.id,
        source="mattermost",
        source_id="p-1",
        track="inbox",
        position=100,
        source_data={},
    )
    session.add(card)
    await session.commit()
    await session.refresh(card)
    monkeypatch.setattr(
        "waggle.api.reactions.MattermostClient.get_post",
        AsyncMock(return_value=_mock_post("chan-1")),
        raising=True,
    )

    r = await logged_in_client.post(
        f"/api/cards/{card.id}/reactions/p-2", json={"emoji": "thumbsup"}
    )

    assert r.status_code == 403


@pytest.mark.asyncio
async def test_add_reaction_on_deleted_post_returns_403(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    monkeypatch.setattr(
        "waggle.api.reactions.MattermostClient.get_post",
        AsyncMock(return_value={}),
        raising=True,
    )

    r = await logged_in_client.post(
        f"/api/cards/{card.id}/reactions/p-2", json={"emoji": "thumbsup"}
    )

    assert r.status_code == 403


@pytest.mark.asyncio
async def test_remove_reaction(logged_in_client: AsyncClient, session, user_id, monkeypatch):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    monkeypatch.setattr(
        "waggle.api.reactions.MattermostClient.get_post",
        AsyncMock(return_value=_mock_post("chan-1")),
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.api.reactions.MattermostClient.verify_token",
        AsyncMock(return_value=MMUser(id="me-user", username="me", display_name="Me")),
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.api.reactions.MattermostClient.remove_reaction",
        AsyncMock(return_value=None),
        raising=True,
    )

    r = await logged_in_client.delete(f"/api/cards/{card.id}/reactions/p-2/thumbsup")
    assert r.status_code == 204


@pytest.mark.asyncio
async def test_reactions_require_auth(client: AsyncClient, session, user_id):
    card = await _seed_card(session, user_id)
    r = await client.post(
        f"/api/cards/{card.id}/reactions/p-2",
        json={"emoji": "thumbsup"},
    )
    assert r.status_code == 401


@pytest.mark.asyncio
async def test_add_reaction_rejects_invalid_emoji_name(
    logged_in_client: AsyncClient,
    session,
    user_id,
):
    """Emoji-name validator blocks path-traversal + other unsafe chars."""
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    # POST body — pydantic validates before dependencies run, so MM isn't hit.
    r = await logged_in_client.post(
        f"/api/cards/{card.id}/reactions/p-2",
        json={"emoji": "../evil"},
    )
    assert r.status_code == 422


@pytest.mark.asyncio
async def test_remove_reaction_rejects_invalid_emoji_name(
    logged_in_client: AsyncClient,
    session,
    user_id,
):
    """Path-parameter validator blocks traversal in DELETE URL."""
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    r = await logged_in_client.delete(f"/api/cards/{card.id}/reactions/p-2/../../evil")
    # FastAPI collapses `../` in routing, so the URL doesn't even match the
    # route (404) — or the pattern validator kicks in (422). Either response
    # means the traversal doesn't reach MM.
    assert r.status_code in (404, 422)
