"""Integration tests for POST /api/mm/cards/content (bulk pass-through)."""

import uuid
from unittest.mock import AsyncMock

from httpx import AsyncClient

from waggle.integrations.mattermost import (
    MattermostError,
    MattermostTokenInvalidError,
    MMChannelBrief,
    MMFile,
    MMPost,
    MMTeam,
)
from waggle.models import Card, ConnectedAccount, User
from waggle.models.base import utcnow


async def _seed_mm_account(session, user_id) -> ConnectedAccount:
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


async def _seed_card(session, user_id, *, source_id: str, account_id=None) -> Card:
    c = Card(
        user_id=user_id,
        account_id=account_id,
        source="mattermost",
        source_id=source_id,
        track="inbox",
        position=100,
        source_data={"post_id": source_id, "channel_id": "chan-1"},
    )
    session.add(c)
    await session.commit()
    await session.refresh(c)
    return c


def _post(
    post_id: str,
    *,
    message: str = "hallo",
    channel: str = "chan-1",
    create_at_ms: int = 1_700_000_000_000,
) -> MMPost:
    return MMPost(
        id=post_id,
        channel_id=channel,
        user_id="author-1",
        message=message,
        create_at_ms=create_at_ms,
        root_id=None,
        files=[MMFile(id="f1", name="foto.png", mime_type="image/png", kind="image")],
        reply_count=2,
    )


def _patch_mm(monkeypatch, *, posts: dict[str, MMPost]) -> None:
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.get_posts_bulk",
        AsyncMock(return_value=posts),
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.get_users_by_ids",
        AsyncMock(
            return_value={
                "author-1": {
                    "id": "author-1",
                    "username": "alice",
                    "first_name": "Alice",
                    "last_name": "A",
                    "last_picture_update": 1700,
                }
            }
        ),
        raising=True,
    )
    # Labels resolve through the two collection endpoints, so those are what a
    # test stubs; get_channel is only the fallback for a channel the user left.
    _patch_mm_labels(
        monkeypatch,
        channels=[
            _brief("chan-1", name="town-square", display_name="Town Square", team_id="t1"),
        ],
    )


def _brief(
    channel_id: str,
    *,
    name: str = "",
    display_name: str = "Kanaal",
    team_id: str = "t1",
    type_: str = "O",
) -> MMChannelBrief:
    return MMChannelBrief(
        id=channel_id,
        type=type_,
        display_name=display_name,
        name=name or channel_id,
        team_id=team_id,
    )


def _patch_mm_labels(
    monkeypatch, *, channels: list[MMChannelBrief], teams: list[MMTeam] | None = None
) -> AsyncMock:
    """Stub /users/me/channels + /users/me/teams. Returns the teams spy so a
    test can assert how often the listing was asked for."""
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.list_my_channels",
        AsyncMock(return_value=channels),
        raising=True,
    )
    if teams is None:
        teams = [MMTeam(id="t1", name="dev-team", display_name="Dev")]
    teams_spy = AsyncMock(return_value=teams)
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.list_my_teams", teams_spy, raising=True
    )
    return teams_spy


async def test_bulk_content_happy_path(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, source_id="p-1", account_id=acct.id)
    _patch_mm(monkeypatch, posts={"p-1": _post("p-1")})

    r = await logged_in_client.post("/api/mm/cards/content", json={"card_ids": [str(card.id)]})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["missing"] == []
    item = body["items"][str(card.id)]
    assert item["message"] == "hallo"
    assert item["author_username"] == "alice"
    assert item["author_avatar_version"] == 1700
    assert item["channel_display_name"] == "Town Square"
    assert item["channel_type"] == "O"
    # The breadcrumb renders the team label from content now that refs drop it.
    assert item["team_name"] == "dev-team"
    assert item["reply_count"] == 2
    assert item["posted_at"].startswith("2023-")
    assert item["attachments"][0]["name"] == "foto.png"
    assert item["attachments"][0]["kind"] == "image"


async def test_bulk_content_leaves_a_missing_timestamp_empty(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    """A post without create_at reads back as "", not as 1970."""
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, source_id="p-1", account_id=acct.id)
    _patch_mm(monkeypatch, posts={"p-1": _post("p-1", create_at_ms=0)})

    r = await logged_in_client.post("/api/mm/cards/content", json={"card_ids": [str(card.id)]})
    assert r.status_code == 200
    assert r.json()["items"][str(card.id)]["posted_at"] == ""


async def test_bulk_content_team_cache_and_teamless_dm(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    """Two channels on one team resolve the team name in one listing; a DM has none."""
    acct = await _seed_mm_account(session, user_id)
    a = await _seed_card(session, user_id, source_id="p-a", account_id=acct.id)
    b = await _seed_card(session, user_id, source_id="p-b", account_id=acct.id)
    dm = await _seed_card(session, user_id, source_id="p-dm", account_id=acct.id)
    _patch_mm(
        monkeypatch,
        posts={
            "p-a": _post("p-a", channel="chan-a"),
            "p-b": _post("p-b", channel="chan-b"),
            "p-dm": _post("p-dm", channel="chan-dm"),
        },
    )

    team_spy = _patch_mm_labels(
        monkeypatch,
        channels=[
            _brief("chan-a"),
            _brief("chan-b"),
            _brief("chan-dm", display_name="", name="dm", team_id="", type_="D"),
        ],
    )

    r = await logged_in_client.post(
        "/api/mm/cards/content", json={"card_ids": [str(a.id), str(b.id), str(dm.id)]}
    )
    assert r.status_code == 200
    items = r.json()["items"]
    assert items[str(a.id)]["team_name"] == "dev-team"
    assert items[str(b.id)]["team_name"] == "dev-team"
    assert items[str(dm.id)]["team_name"] == ""
    # Three channels, two teams' worth of labels, one listing.
    team_spy.assert_awaited_once()


async def test_bulk_content_marks_vanished_posts_missing(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    kept = await _seed_card(session, user_id, source_id="p-keep", account_id=acct.id)
    gone = await _seed_card(session, user_id, source_id="p-gone", account_id=acct.id)
    _patch_mm(monkeypatch, posts={"p-keep": _post("p-keep")})

    r = await logged_in_client.post(
        "/api/mm/cards/content", json={"card_ids": [str(kept.id), str(gone.id)]}
    )
    assert r.status_code == 200
    body = r.json()
    assert str(kept.id) in body["items"]
    assert body["missing"] == [str(gone.id)]


async def test_bulk_content_ignores_foreign_cards(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    await _seed_mm_account(session, user_id)
    other = User(
        oidc_sub="other-content-user",
        email="other-content@example.com",
        terms_accepted_at=utcnow(),
        terms_version=1,
    )
    session.add(other)
    await session.flush()
    foreign = await _seed_card(session, other.id, source_id="p-foreign", account_id=None)
    _patch_mm(monkeypatch, posts={})

    r = await logged_in_client.post(
        "/api/mm/cards/content", json={"card_ids": [str(foreign.id), str(uuid.uuid4())]}
    )
    assert r.status_code == 200
    # Not yours and unknown: absent everywhere, not even in `missing`.
    assert r.json() == {"items": {}, "missing": []}


async def test_bulk_content_card_without_account_is_missing(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    card = await _seed_card(session, user_id, source_id="p-legacy", account_id=None)
    _patch_mm(monkeypatch, posts={})

    r = await logged_in_client.post("/api/mm/cards/content", json={"card_ids": [str(card.id)]})
    assert r.status_code == 200
    assert r.json()["missing"] == [str(card.id)]


async def test_bulk_content_token_invalid_401(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, source_id="p-1", account_id=acct.id)
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.get_posts_bulk",
        AsyncMock(side_effect=MattermostTokenInvalidError("unauthorized")),
        raising=True,
    )

    r = await logged_in_client.post("/api/mm/cards/content", json={"card_ids": [str(card.id)]})
    assert r.status_code == 401


async def test_bulk_content_upstream_error_502_sanitized(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, source_id="p-1", account_id=acct.id)
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.get_posts_bulk",
        AsyncMock(side_effect=MattermostError("bulk failed: HTTP 500")),
        raising=True,
    )

    r = await logged_in_client.post("/api/mm/cards/content", json={"card_ids": [str(card.id)]})
    assert r.status_code == 502
    assert r.json()["detail"] == "mattermost error: MattermostError"


async def test_bulk_content_requires_auth(client: AsyncClient):
    r = await client.post("/api/mm/cards/content", json={"card_ids": [str(uuid.uuid4())]})
    assert r.status_code == 401


async def test_bulk_content_rejects_oversized_batch(logged_in_client: AsyncClient):
    ids = [str(uuid.uuid4()) for _ in range(201)]
    r = await logged_in_client.post("/api/mm/cards/content", json={"card_ids": ids})
    assert r.status_code == 422
