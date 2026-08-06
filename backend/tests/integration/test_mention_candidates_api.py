"""Integration tests for GET /api/mm/cards/{card_id}/mention-candidates."""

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
from waggle.models.base import utcnow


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
async def test_mention_candidates_happy_path(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)

    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.autocomplete_users",
        AsyncMock(
            return_value=[
                MMUserAutocomplete(
                    id="u-1",
                    username="alice",
                    display_name="Alice A",
                    last_picture_update=1700000000000,
                ),
                MMUserAutocomplete(
                    id="u-2", username="bob", display_name="Bob B", last_picture_update=0
                ),
            ]
        ),
        raising=True,
    )

    r = await logged_in_client.get(
        f"/api/mm/cards/{card.id}/mention-candidates", params={"q": "al"}
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert len(body["users"]) == 2
    assert body["users"][0] == {
        "id": "u-1",
        "username": "alice",
        "display_name": "Alice A",
        "avatar_version": 1700000000000,
    }
    assert body["users"][1]["avatar_version"] == 0


@pytest.mark.asyncio
async def test_mention_candidates_empty_query_returns_channel_members(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)

    members = AsyncMock(
        return_value=[
            MMUserAutocomplete(
                id="u-1", username="alice", display_name="Alice A", last_picture_update=0
            )
        ]
    )
    autocomplete = AsyncMock(return_value=[])
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.list_channel_members",
        members,
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.autocomplete_users",
        autocomplete,
        raising=True,
    )

    r = await logged_in_client.get(f"/api/mm/cards/{card.id}/mention-candidates")
    assert r.status_code == 200
    assert [u["username"] for u in r.json()["users"]] == ["alice"]
    # Bare `@` -> channel members (recent-prefill), not the autocomplete path.
    members.assert_awaited_once_with("chan-1", limit=100)
    autocomplete.assert_not_called()


@pytest.mark.asyncio
async def test_mention_candidates_unknown_card_returns_404(
    logged_in_client: AsyncClient, session, user_id
):
    await _seed_mm_account(session, user_id)
    r = await logged_in_client.get(
        f"/api/mm/cards/{uuid.uuid4()}/mention-candidates", params={"q": "a"}
    )
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_mention_candidates_other_users_card_returns_404(
    logged_in_client: AsyncClient, session, user_id
):
    await _seed_mm_account(session, user_id)
    other_user = User(
        oidc_sub="other-user-sub-139",
        email="other139@example.com",
        terms_accepted_at=utcnow(),
        terms_version=1,
    )
    session.add(other_user)
    await session.flush()
    other = await _seed_card(session, other_user.id)
    r = await logged_in_client.get(
        f"/api/mm/cards/{other.id}/mention-candidates", params={"q": "a"}
    )
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_mention_candidates_non_mm_card_returns_400(
    logged_in_client: AsyncClient, session, user_id
):
    await _seed_mm_account(session, user_id)
    # source != mattermost. Card model only allows "mattermost" via the
    # API, but a defensively crafted row exercises the branch.
    card = await _seed_card(session, user_id, source="rss")
    r = await logged_in_client.get(f"/api/mm/cards/{card.id}/mention-candidates", params={"q": "a"})
    assert r.status_code == 400


@pytest.mark.asyncio
async def test_mention_candidates_missing_channel_id_returns_400(
    logged_in_client: AsyncClient, session, user_id
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, source_data={}, account_id=acct.id)
    r = await logged_in_client.get(f"/api/mm/cards/{card.id}/mention-candidates", params={"q": "a"})
    assert r.status_code == 400


@pytest.mark.asyncio
async def test_mention_candidates_rejects_invalid_query_chars(
    logged_in_client: AsyncClient, session, user_id
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    r = await logged_in_client.get(
        f"/api/mm/cards/{card.id}/mention-candidates", params={"q": "a;b"}
    )
    assert r.status_code == 400
    assert r.json()["detail"] == "invalid query"


@pytest.mark.asyncio
async def test_mention_candidates_accepts_spaced_full_name(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    spy = AsyncMock(
        return_value=[
            MMUserAutocomplete(
                id="u-9",
                username="anne.schuth",
                display_name="Anne Schuth",
                last_picture_update=0,
            )
        ]
    )
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.autocomplete_users", spy, raising=True
    )

    r = await logged_in_client.get(
        f"/api/mm/cards/{card.id}/mention-candidates", params={"q": "  anne schuth  "}
    )
    assert r.status_code == 200, r.text
    assert r.json()["users"][0]["username"] == "anne.schuth"
    # Surrounding whitespace is stripped; the multi-term name reaches MM.
    spy.assert_awaited_once_with("chan-1", "anne schuth", limit=20)


@pytest.mark.asyncio
async def test_mention_candidates_whitespace_only_query_falls_back_to_members(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    members = AsyncMock(return_value=[])
    autocomplete = AsyncMock(return_value=[])
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.list_channel_members",
        members,
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.autocomplete_users",
        autocomplete,
        raising=True,
    )

    r = await logged_in_client.get(
        f"/api/mm/cards/{card.id}/mention-candidates", params={"q": "   "}
    )
    assert r.status_code == 200
    assert r.json() == {"users": []}
    # Whitespace strips to empty -> the channel-members (prefill) path.
    members.assert_awaited_once_with("chan-1", limit=100)
    autocomplete.assert_not_called()


@pytest.mark.asyncio
async def test_mention_candidates_rejects_overlong_query(
    logged_in_client: AsyncClient, session, user_id
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    r = await logged_in_client.get(
        f"/api/mm/cards/{card.id}/mention-candidates", params={"q": "a" * 65}
    )
    # FastAPI Query(max_length=64) -> 422 before the handler runs.
    assert r.status_code == 422


@pytest.mark.asyncio
async def test_mention_candidates_token_invalid_returns_401(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.autocomplete_users",
        AsyncMock(side_effect=MattermostTokenInvalidError("unauthorized")),
        raising=True,
    )
    r = await logged_in_client.get(f"/api/mm/cards/{card.id}/mention-candidates", params={"q": "a"})
    assert r.status_code == 401
    assert r.json()["detail"] == "mattermost token invalid"


@pytest.mark.asyncio
async def test_mention_candidates_upstream_error_returns_502_sanitized(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.autocomplete_users",
        AsyncMock(side_effect=MattermostError("autocomplete failed: HTTP 500")),
        raising=True,
    )
    r = await logged_in_client.get(f"/api/mm/cards/{card.id}/mention-candidates", params={"q": "a"})
    assert r.status_code == 502
    # Detail must not leak the upstream message body.
    assert r.json()["detail"] == "mattermost error: MattermostError"


@pytest.mark.asyncio
async def test_mention_candidates_requires_auth(client: AsyncClient, session, user_id):
    card = await _seed_card(session, user_id)
    r = await client.get(f"/api/mm/cards/{card.id}/mention-candidates", params={"q": "a"})
    assert r.status_code == 401


# --- channel-scoped mention-candidates (new-message composer) ---------------


@pytest.mark.asyncio
async def test_channel_mention_candidates_happy_path(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.autocomplete_users",
        AsyncMock(
            return_value=[
                MMUserAutocomplete(
                    id="u-1", username="alice", display_name="Alice A", last_picture_update=0
                ),
            ]
        ),
        raising=True,
    )
    r = await logged_in_client.get(
        "/api/mm/mention-candidates",
        params={"account_id": acct.id, "channel_id": "chan-9", "q": "al"},
    )
    assert r.status_code == 200
    assert [u["username"] for u in r.json()["users"]] == ["alice"]


@pytest.mark.asyncio
async def test_channel_mention_candidates_bare_at_lists_members(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.list_channel_members",
        AsyncMock(
            return_value=[
                MMUserAutocomplete(
                    id="u-2", username="bob", display_name="Bob B", last_picture_update=0
                ),
            ]
        ),
        raising=True,
    )
    r = await logged_in_client.get(
        "/api/mm/mention-candidates",
        params={"account_id": acct.id, "channel_id": "chan-9"},
    )
    assert r.status_code == 200
    assert [u["username"] for u in r.json()["users"]] == ["bob"]


@pytest.mark.asyncio
async def test_channel_mention_candidates_rejects_invalid_query(
    logged_in_client: AsyncClient, session, user_id
):
    acct = await _seed_mm_account(session, user_id)
    r = await logged_in_client.get(
        "/api/mm/mention-candidates",
        params={"account_id": acct.id, "channel_id": "chan-9", "q": "bad!query"},
    )
    assert r.status_code == 400


@pytest.mark.asyncio
async def test_channel_mention_candidates_other_users_account_returns_404(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    """account_id comes straight from the query string, so the user_id filter in
    get_mm_client_for_card is the only tenant guard. Pin it: another user's
    account must 404 without ever touching Mattermost."""
    other_user = User(
        oidc_sub="other-user-sub-380",
        email="other380@example.com",
        terms_accepted_at=utcnow(),
        terms_version=1,
    )
    session.add(other_user)
    await session.flush()
    other_acct = await _seed_mm_account(session, other_user.id)

    members = AsyncMock(return_value=[])
    autocomplete = AsyncMock(return_value=[])
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.list_channel_members",
        members,
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.autocomplete_users",
        autocomplete,
        raising=True,
    )

    r = await logged_in_client.get(
        "/api/mm/mention-candidates",
        params={"account_id": other_acct.id, "channel_id": "chan-9", "q": "al"},
    )
    assert r.status_code == 404
    members.assert_not_called()
    autocomplete.assert_not_called()


@pytest.mark.asyncio
async def test_channel_mention_candidates_requires_auth(client: AsyncClient, session, user_id):
    acct = await _seed_mm_account(session, user_id)
    r = await client.get(
        "/api/mm/mention-candidates",
        params={"account_id": acct.id, "channel_id": "chan-9", "q": "a"},
    )
    assert r.status_code == 401
