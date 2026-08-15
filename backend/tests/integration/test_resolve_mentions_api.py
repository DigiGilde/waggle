"""Integration tests for POST /api/mm/cards/{card_id}/resolve-mentions."""

import uuid
from unittest.mock import AsyncMock

import pytest
from httpx import AsyncClient

from waggle.integrations.mattermost import (
    MattermostError,
    MattermostTokenInvalidError,
    MMUserAutocomplete,
)
from waggle.models import Card, ConnectedAccount, User


async def _seed_card(
    session,
    user_id: str,
    *,
    source: str = "mattermost",
    source_data: dict | None = None,
    account_id: str | None = None,
) -> Card:
    c = Card(
        user_id=user_id,
        account_id=account_id,
        source=source,
        source_id="p-1",
        track="inbox",
        position=100,
        source_data=source_data if source_data is not None else {"channel_id": "chan-1"},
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


@pytest.mark.asyncio
async def test_resolve_mentions_happy_path(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)

    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.resolve_channel_usernames",
        AsyncMock(
            return_value={
                "alice": MMUserAutocomplete(
                    id="u-1",
                    username="alice",
                    display_name="Alice A",
                    last_picture_update=1700000000000,
                    position="Senior Engineer",
                )
            }
        ),
        raising=True,
    )

    r = await logged_in_client.post(
        f"/api/mm/cards/{card.id}/resolve-mentions", json={"names": ["alice", "bob"]}
    )
    assert r.status_code == 200, r.text
    assert r.json() == {
        "users": {
            "alice": {
                "user_id": "u-1",
                "username": "alice",
                "display_name": "Alice A",
                "avatar_version": 1700000000000,
                "position": "Senior Engineer",
            }
        }
    }


@pytest.mark.asyncio
async def test_resolve_mentions_empty_names_skips_mm_call(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    spy = AsyncMock(return_value={})
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.resolve_channel_usernames",
        spy,
        raising=True,
    )

    r = await logged_in_client.post(f"/api/mm/cards/{card.id}/resolve-mentions", json={})
    assert r.status_code == 200
    assert r.json() == {"users": {}}
    spy.assert_not_awaited()


@pytest.mark.asyncio
async def test_resolve_mentions_filters_special_and_invalid_and_caps(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    spy = AsyncMock(return_value={})
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.resolve_channel_usernames",
        spy,
        raising=True,
    )

    extra = [f"user{i}" for i in range(40)]
    r = await logged_in_client.post(
        f"/api/mm/cards/{card.id}/resolve-mentions",
        json={"names": ["here", "channel", "all", "bad;tok", "ALICE", "alice", *extra]},
    )
    assert r.status_code == 200
    spy.assert_awaited_once()
    passed = spy.await_args.args[1]
    # here/channel/all dropped, "bad;tok" dropped (charset), ALICE lowercased
    # and de-duped with alice, list capped at 30.
    assert "here" not in passed
    assert "channel" not in passed
    assert "all" not in passed
    assert "bad;tok" not in passed
    assert passed.count("alice") == 1
    assert len(passed) <= 30


@pytest.mark.asyncio
async def test_resolve_mentions_non_member_absent(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.resolve_channel_usernames",
        AsyncMock(return_value={}),
        raising=True,
    )
    r = await logged_in_client.post(
        f"/api/mm/cards/{card.id}/resolve-mentions", json={"names": ["ghost"]}
    )
    assert r.status_code == 200
    assert r.json() == {"users": {}}


@pytest.mark.asyncio
async def test_resolve_mentions_unknown_card_404(logged_in_client: AsyncClient, session, user_id):
    await _seed_mm_account(session, user_id)
    r = await logged_in_client.post(
        f"/api/mm/cards/{uuid.uuid4()}/resolve-mentions", json={"names": ["alice"]}
    )
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_resolve_mentions_other_users_card_404(
    logged_in_client: AsyncClient, session, user_id
):
    await _seed_mm_account(session, user_id)
    other = User(oidc_sub="other-sub", email="other@example.com")
    session.add(other)
    await session.commit()
    await session.refresh(other)
    foreign = await _seed_card(session, other.id)
    r = await logged_in_client.post(
        f"/api/mm/cards/{foreign.id}/resolve-mentions", json={"names": ["alice"]}
    )
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_resolve_mentions_non_mm_card_400(logged_in_client: AsyncClient, session, user_id):
    await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, source="rss", source_data={})
    r = await logged_in_client.post(
        f"/api/mm/cards/{card.id}/resolve-mentions", json={"names": ["alice"]}
    )
    assert r.status_code == 400


@pytest.mark.asyncio
async def test_resolve_mentions_missing_channel_id_400(
    logged_in_client: AsyncClient, session, user_id
):
    await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, source_data={"post_id": "p"})
    r = await logged_in_client.post(
        f"/api/mm/cards/{card.id}/resolve-mentions", json={"names": ["alice"]}
    )
    assert r.status_code == 400


@pytest.mark.asyncio
async def test_resolve_mentions_token_invalid_401(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.resolve_channel_usernames",
        AsyncMock(side_effect=MattermostTokenInvalidError("unauthorized")),
        raising=True,
    )
    r = await logged_in_client.post(
        f"/api/mm/cards/{card.id}/resolve-mentions", json={"names": ["alice"]}
    )
    assert r.status_code == 401
    assert r.json()["detail"] == "mattermost token invalid"


@pytest.mark.asyncio
async def test_resolve_mentions_upstream_error_502_sanitized(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.resolve_channel_usernames",
        AsyncMock(side_effect=MattermostError("channel members failed: HTTP 500")),
        raising=True,
    )
    r = await logged_in_client.post(
        f"/api/mm/cards/{card.id}/resolve-mentions", json={"names": ["alice"]}
    )
    assert r.status_code == 502
    assert r.json()["detail"] == "mattermost error: MattermostError"


@pytest.mark.asyncio
async def test_resolve_mentions_requires_auth(client: AsyncClient, session, user_id):
    card = await _seed_card(session, user_id)
    r = await client.post(f"/api/mm/cards/{card.id}/resolve-mentions", json={"names": ["alice"]})
    assert r.status_code == 401
