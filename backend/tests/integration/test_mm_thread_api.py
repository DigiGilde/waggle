"""Integration tests for /api/mm/thread/{card_id}."""

from __future__ import annotations

import uuid
from typing import Any

from waggle.config import get_settings
from waggle.crypto import encrypt_token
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


async def _seed_mm_card(
    session, user_id: str, *, post_id: str = "post-saved", account_id: str | None = None
) -> Card:
    card = Card(
        user_id=user_id,
        account_id=account_id,
        source="mattermost",
        source_id=post_id,
        track="inbox",
        position=100,
        source_data={
            "post_id": post_id,
            "channel_id": "c1",
            "channel_name": "dev",
            "team_name": "team",
            "permalink": "https://mm.example/team/pl/" + post_id,
            "message": "root message",
            "posted_at": "2025-01-01T10:00:00+00:00",
            "thread_root_id": None,
            "attachments": [],
        },
    )
    session.add(card)
    await session.commit()
    return card


def _patch_mm_client(
    monkeypatch, thread_payload: dict[str, Any], users_payload: list[dict[str, Any]]
):
    """Stub MattermostClient.get_thread + get_users_by_ids at instance level."""
    from waggle.integrations import mattermost as mm_module

    async def fake_get_thread(self, post_id: str) -> dict[str, Any]:
        return thread_payload

    async def fake_users_by_ids(self, user_ids: list[str]) -> dict[str, dict[str, Any]]:
        return {u["id"]: u for u in users_payload if u["id"] in set(user_ids)}

    monkeypatch.setattr(mm_module.MattermostClient, "get_thread", fake_get_thread)
    monkeypatch.setattr(mm_module.MattermostClient, "get_users_by_ids", fake_users_by_ids)


async def test_thread_requires_auth(client, session, user_id) -> None:
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id, account_id=acct.id)
    r = await client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 401


async def test_thread_returns_chronological_messages(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id, post_id="post-saved", account_id=acct.id)

    # Saved = root. Reply comes later. MM `order` follows newest-first by
    # convention — we expect our API to sort on posted_at ASC itself.
    thread = {
        "order": ["post-reply-2", "post-reply-1", "post-saved"],
        "posts": {
            "post-saved": {
                "id": "post-saved",
                "user_id": "u-alice",
                "message": "root",
                "create_at": 1_700_000_000_000,
                "root_id": "",
            },
            "post-reply-1": {
                "id": "post-reply-1",
                "user_id": "u-bob",
                "message": "reply 1",
                "create_at": 1_700_000_060_000,
                "root_id": "post-saved",
            },
            "post-reply-2": {
                "id": "post-reply-2",
                "user_id": "u-alice",
                "message": "reply 2",
                "create_at": 1_700_000_120_000,
                "root_id": "post-saved",
            },
        },
    }
    users = [
        {"id": "u-alice", "username": "alice", "first_name": "Alice", "last_name": "A"},
        {"id": "u-bob", "username": "bob", "first_name": "", "last_name": ""},
    ]
    _patch_mm_client(monkeypatch, thread, users)

    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["root_post_id"] == "post-saved"
    assert body["saved_post_id"] == "post-saved"
    ids = [m["post_id"] for m in body["messages"]]
    assert ids == ["post-saved", "post-reply-1", "post-reply-2"]

    saved = body["messages"][0]
    assert saved["is_root"] is True
    assert saved["is_saved"] is True
    assert saved["author_display_name"] == "Alice A"

    # Bob has empty name → fallback to username.
    reply = body["messages"][1]
    assert reply["author_display_name"] == "bob"
    assert reply["is_root"] is False
    assert reply["is_saved"] is False


async def test_thread_with_saved_that_is_not_root(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """Saved = reply, not root. is_saved flag must be on reply, is_root on root."""
    acct = await _seed_mm_account(session, user_id)
    # Card points to a reply-post.
    card = await _seed_mm_card(session, user_id, post_id="post-reply-1", account_id=acct.id)

    thread = {
        "order": ["post-reply-1", "post-root"],
        "posts": {
            "post-root": {
                "id": "post-root",
                "user_id": "u-alice",
                "message": "this is where it started",
                "create_at": 1_700_000_000_000,
                "root_id": "",
            },
            "post-reply-1": {
                "id": "post-reply-1",
                "user_id": "u-bob",
                "message": "saved reply",
                "create_at": 1_700_000_030_000,
                "root_id": "post-root",
            },
        },
    }
    users = [
        {"id": "u-alice", "username": "alice"},
        {"id": "u-bob", "username": "bob"},
    ]
    _patch_mm_client(monkeypatch, thread, users)

    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 200
    body = r.json()
    assert body["root_post_id"] == "post-root"
    assert body["saved_post_id"] == "post-reply-1"

    by_id = {m["post_id"]: m for m in body["messages"]}
    assert by_id["post-root"]["is_root"] is True
    assert by_id["post-root"]["is_saved"] is False
    assert by_id["post-reply-1"]["is_root"] is False
    assert by_id["post-reply-1"]["is_saved"] is True

    # Chronological order.
    assert [m["post_id"] for m in body["messages"]] == ["post-root", "post-reply-1"]


async def test_thread_rejects_non_mm_card(logged_in_client, session, user_id) -> None:
    # Defensive check: legacy DB rows with a source other than 'mattermost'
    # remain present but must not trigger a thread resolve.
    account = await _seed_mm_account(session, user_id)
    legacy_card = Card(
        user_id=account.user_id,
        source="legacy",
        source_id="legacy-1",
        track="inbox",
        position=100,
        source_data={"title": "x"},
    )
    session.add(legacy_card)
    await session.commit()
    r = await logged_in_client.get(f"/api/mm/thread/{legacy_card.id}")
    assert r.status_code == 400


async def test_thread_404_on_missing_card(logged_in_client) -> None:
    r = await logged_in_client.get(f"/api/mm/thread/{uuid.uuid4()}")
    assert r.status_code == 404


async def test_thread_response_groups_reactions_and_marks_mine(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id, post_id="root-post", account_id=acct.id)

    thread = {
        "order": ["root-post"],
        "posts": {
            "root-post": {
                "id": "root-post",
                "channel_id": "chan-1",
                "user_id": "other",
                "root_id": "",
                "message": "hello",
                "create_at": 1_700_000_000_000,
                "metadata": {
                    "reactions": [
                        # Non-dict entry: exercises the route's reactor-id
                        # collection skip branch (and is ignored downstream).
                        "not-a-dict",
                        {"user_id": "me-user", "emoji_name": "thumbsup"},
                        {"user_id": "other-user", "emoji_name": "thumbsup"},
                        {"user_id": "me-user", "emoji_name": "tada"},
                    ],
                },
            },
        },
    }
    users = [
        {
            "id": "me-user",
            "username": "mij",
            "first_name": "Mij",
            "last_name": "Zelf",
            "last_picture_update": 3,
        },
        {"id": "other-user", "username": "andre", "first_name": "Andre", "last_name": "B"},
    ]
    _patch_mm_client(monkeypatch, thread, users)

    from waggle.integrations import mattermost as mm_module
    from waggle.integrations.mattermost import MMUser

    async def fake_verify_token(self) -> MMUser:
        return MMUser(id="me-user", username="me", display_name="Me")

    monkeypatch.setattr(mm_module.MattermostClient, "verify_token", fake_verify_token)

    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 200, r.text
    body = r.json()
    msg = next(m for m in body["messages"] if m["post_id"] == "root-post")
    by_emoji = {r_["emoji"]: r_ for r_ in msg["reactions"]}
    assert by_emoji["thumbsup"] == {
        "emoji": "thumbsup",
        "count": 2,
        "mine": True,
        "reactors": [
            {
                "user_id": "me-user",
                "display_name": "Mij Zelf",
                "username": "mij",
                "avatar_version": 3,
                "mine": True,
            },
            {
                "user_id": "other-user",
                "display_name": "Andre B",
                "username": "andre",
                "avatar_version": 0,
                "mine": False,
            },
        ],
    }
    assert by_emoji["tada"] == {
        "emoji": "tada",
        "count": 1,
        "mine": True,
        "reactors": [
            {
                "user_id": "me-user",
                "display_name": "Mij Zelf",
                "username": "mij",
                "avatar_version": 3,
                "mine": True,
            },
        ],
    }
    assert body["current_user"] == {
        "user_id": "me-user",
        "display_name": "Mij Zelf",
        "username": "mij",
        "avatar_version": 3,
        "mine": True,
    }
