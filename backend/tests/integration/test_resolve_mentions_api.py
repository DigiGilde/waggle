"""Integration tests for POST /api/mm/resolve-mentions."""

import uuid
from unittest.mock import AsyncMock

import pytest
from httpx import AsyncClient

from waggle.integrations.mattermost import (
    MattermostError,
    MattermostTokenInvalidError,
    MMUserAutocomplete,
)
from waggle.models import ConnectedAccount, User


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


URL = "/api/mm/resolve-mentions"
CHANNEL = "c" * 26


def _body(acct: ConnectedAccount, names: list[str] | None = None, **extra) -> dict:
    body = {"account_id": str(acct.id), "channel_id": CHANNEL, **extra}
    if names is not None:
        body["names"] = names
    return body


@pytest.mark.asyncio
async def test_resolve_mentions_happy_path(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)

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

    r = await logged_in_client.post(URL, json=_body(acct, ["alice", "bob"]))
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
    spy = AsyncMock(return_value={})
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.resolve_channel_usernames",
        spy,
        raising=True,
    )

    r = await logged_in_client.post(URL, json=_body(acct))
    assert r.status_code == 200
    assert r.json() == {"users": {}}
    spy.assert_not_awaited()


@pytest.mark.asyncio
async def test_resolve_mentions_filters_special_and_invalid_and_caps(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    spy = AsyncMock(return_value={})
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.resolve_channel_usernames",
        spy,
        raising=True,
    )

    extra = [f"user{i}" for i in range(40)]
    r = await logged_in_client.post(
        URL,
        json=_body(acct, ["here", "channel", "all", "bad;tok", "ALICE", "alice", *extra]),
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
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.resolve_channel_usernames",
        AsyncMock(return_value={}),
        raising=True,
    )
    r = await logged_in_client.post(URL, json=_body(acct, ["ghost"]))
    assert r.status_code == 200
    assert r.json() == {"users": {}}


@pytest.mark.asyncio
async def test_resolve_mentions_token_invalid_401(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.resolve_channel_usernames",
        AsyncMock(side_effect=MattermostTokenInvalidError("unauthorized")),
        raising=True,
    )
    r = await logged_in_client.post(URL, json=_body(acct, ["alice"]))
    assert r.status_code == 401
    assert r.json()["detail"] == "mattermost token invalid"


@pytest.mark.asyncio
async def test_resolve_mentions_upstream_error_502_sanitized(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.resolve_channel_usernames",
        AsyncMock(side_effect=MattermostError("channel members failed: HTTP 500")),
        raising=True,
    )
    r = await logged_in_client.post(URL, json=_body(acct, ["alice"]))
    assert r.status_code == 502
    assert r.json()["detail"] == "mattermost error: MattermostError"


@pytest.mark.asyncio
async def test_resolve_mentions_asks_the_given_channel(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    spy = AsyncMock(return_value={})
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.resolve_channel_usernames",
        spy,
        raising=True,
    )
    r = await logged_in_client.post(URL, json=_body(acct, ["alice"]))
    assert r.status_code == 200
    assert spy.await_args.args[0] == CHANNEL


@pytest.mark.asyncio
async def test_resolve_mentions_unknown_account_404(
    logged_in_client: AsyncClient, session, user_id
):
    r = await logged_in_client.post(
        URL, json={"account_id": str(uuid.uuid4()), "channel_id": CHANNEL, "names": ["alice"]}
    )
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_resolve_mentions_other_users_account_404(
    logged_in_client: AsyncClient, session, user_id
):
    other = User(oidc_sub="other-sub", email="other@example.com")
    session.add(other)
    await session.commit()
    await session.refresh(other)
    foreign = await _seed_mm_account(session, other.id)
    r = await logged_in_client.post(URL, json=_body(foreign, ["alice"]))
    assert r.status_code == 404


@pytest.mark.asyncio
@pytest.mark.parametrize("channel_id", ["", "chan-1", "../users/me", "C" * 26])
async def test_resolve_mentions_rejects_a_malformed_channel_id(
    logged_in_client: AsyncClient, session, user_id, channel_id
):
    acct = await _seed_mm_account(session, user_id)
    r = await logged_in_client.post(URL, json=_body(acct, ["alice"], channel_id=channel_id))
    assert r.status_code == 422


@pytest.mark.asyncio
async def test_resolve_mentions_requires_auth(client: AsyncClient, session, user_id):
    acct = await _seed_mm_account(session, user_id)
    r = await client.post(URL, json=_body(acct, ["alice"]))
    assert r.status_code == 401
