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
        track="todo",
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
    # The thread travels with each message, so a client can tell which one a
    # reply belongs to without the thread around it.
    assert saved["root_id"] == ""
    assert body["messages"][1]["root_id"] == "post-saved"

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


async def test_thread_payload_key_sets_are_exact(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """Pin the wire shape: every level has a fixed key set, no conditional key."""
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id, post_id="post-saved", account_id=acct.id)

    thread = {
        "order": ["post-saved", "post-reply"],
        "posts": {
            "post-saved": {
                "id": "post-saved",
                "user_id": "u-me",
                "message": "root",
                "create_at": 1_700_000_000_000,
                "root_id": "",
                "metadata": {
                    "files": [
                        {
                            "id": "f1",
                            "name": "a.png",
                            "mime_type": "image/png",
                            "size": 1234,
                            "width": 100,
                            "height": 50,
                        },
                    ],
                    "reactions": [{"user_id": "u-me", "emoji_name": "tada"}],
                },
            },
            "post-reply": {
                "id": "post-reply",
                "user_id": "u-other",
                "message": "",
                "create_at": 1_700_000_060_000,
                "root_id": "post-saved",
            },
        },
    }
    users = [
        {
            "id": "u-me",
            "username": "me",
            "first_name": "Me",
            "last_name": "",
            "last_picture_update": 7,
        },
        {"id": "u-other", "username": "", "first_name": "", "last_name": ""},
    ]
    _patch_mm_client(monkeypatch, thread, users)

    from waggle.integrations import mattermost as mm_module
    from waggle.integrations.mattermost import MMUser

    async def fake_verify_token(self) -> MMUser:
        return MMUser(id="u-me", username="me", display_name="Me")

    monkeypatch.setattr(mm_module.MattermostClient, "verify_token", fake_verify_token)

    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 200, r.text
    body = r.json()

    assert set(body) == {"messages", "root_post_id", "saved_post_id", "current_user"}

    message_keys = {
        "post_id",
        "author_id",
        "author_username",
        "author_display_name",
        "author_avatar_version",
        "message",
        "posted_at",
        "is_root",
        "is_saved",
        "root_id",
        "reply_count",
        "last_reply_at",
        "is_following",
        "attachments",
        "reactions",
    }
    reactor_keys = {"user_id", "display_name", "username", "avatar_version", "mine"}
    assert set(body["current_user"]) == reactor_keys
    assert [set(m) for m in body["messages"]] == [message_keys, message_keys]

    saved, reply = body["messages"]
    assert [set(a) for a in saved["attachments"]] == [{"id", "name", "mime_type", "size", "kind"}]
    assert [set(rx) for rx in saved["reactions"]] == [{"emoji", "count", "mine", "reactors"}]
    assert [set(rt) for rt in saved["reactions"][0]["reactors"]] == [reactor_keys]
    assert reply["attachments"] == []
    assert reply["reactions"] == []
    # Empty strings and zero are legitimate values, not absent keys.
    assert reply["message"] == ""
    assert reply["author_username"] == ""
    assert reply["author_display_name"] == ""
    assert reply["author_avatar_version"] == 0
    assert saved["posted_at"] == "2023-11-14T22:13:20+00:00"


async def test_thread_sorts_undated_posts_last_without_failing(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """A missing, non-numeric or out-of-range create_at must not 500 or sort first."""
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id, post_id="post-dated", account_id=acct.id)

    thread = {
        "order": ["post-dated"],
        "posts": {
            "post-missing": {"id": "post-missing", "user_id": "u", "root_id": "post-dated"},
            # MM's create_at has no omitempty: an unset timestamp arrives as 0.
            "post-zero": {
                "id": "post-zero",
                "user_id": "u",
                "root_id": "post-dated",
                "create_at": 0,
            },
            "post-text": {
                "id": "post-text",
                "user_id": "u",
                "root_id": "post-dated",
                "create_at": "1700000000000",
            },
            "post-huge": {
                "id": "post-huge",
                "user_id": "u",
                "root_id": "post-dated",
                "create_at": 10**30,
            },
            "post-dated": {
                "id": "post-dated",
                "user_id": "u",
                "root_id": "",
                "create_at": 1_700_000_000_000,
            },
        },
    }
    _patch_mm_client(monkeypatch, thread, [{"id": "u", "username": "u"}])

    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 200, r.text
    body = r.json()
    assert [m["post_id"] for m in body["messages"]] == [
        "post-dated",
        "post-missing",
        "post-zero",
        "post-text",
        "post-huge",
    ]
    assert body["messages"][1]["posted_at"] == "1970-01-01T00:00:00+00:00"


async def test_thread_rejects_missing_post_id(logged_in_client, session, user_id) -> None:
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id, account_id=acct.id)
    card.source_data = {**card.source_data, "post_id": ""}
    await session.commit()

    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 400
    assert r.json()["detail"] == "card missing post_id"


async def test_thread_rejects_non_string_post_id(logged_in_client, session, user_id) -> None:
    """An imported card can hold anything under post_id: a 400 that says so, not a 500."""
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id, account_id=acct.id)
    card.source_data = {**card.source_data, "post_id": 12345}
    await session.commit()

    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 400
    assert r.json()["detail"] == "card post_id is not a string"


async def test_thread_survives_non_string_text_fields(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """A non-string where MM promises text degrades to "", it does not 500."""
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id, post_id="p-1", account_id=acct.id)

    thread = {
        "order": ["p-1"],
        "posts": {
            "p-1": {
                "id": "p-1",
                "user_id": 42,
                "message": 42,
                "create_at": 1_700_000_000_000,
                "root_id": "",
                "metadata": {
                    "files": [{"id": "f1", "name": 7, "mime_type": 7, "size": 1}],
                    "reactions": [{"user_id": "u", "emoji_name": "tada"}],
                },
            },
        },
    }
    _patch_mm_client(monkeypatch, thread, [{"id": "u", "username": 9}])

    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 200, r.text
    msg = r.json()["messages"][0]
    assert msg["author_id"] == ""
    assert msg["message"] == ""
    assert msg["attachments"][0] == {
        "id": "f1",
        "name": "",
        "mime_type": "",
        "size": 1,
        "kind": "other",
    }
    assert msg["reactions"][0]["reactors"][0] == {
        "user_id": "u",
        "display_name": "",
        "username": "",
        "avatar_version": 0,
        "mine": False,
    }


async def test_thread_root_ignores_non_string_order_entry(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """No post has an empty root_id and order[0] is not a string -> fall back to saved."""
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id, post_id="p-saved", account_id=acct.id)

    thread = {
        "order": [{"id": "p-saved"}],
        "posts": {
            "p-saved": {
                "id": "p-saved",
                "user_id": "u",
                "message": "x",
                "create_at": 1_700_000_000_000,
                "root_id": "p-gone",
            },
        },
    }
    _patch_mm_client(monkeypatch, thread, [{"id": "u", "username": "u"}])

    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 200, r.text
    assert r.json()["root_post_id"] == "p-saved"


async def test_thread_rejects_non_mm_card(logged_in_client, session, user_id) -> None:
    # Defensive check: legacy DB rows with a source other than 'mattermost'
    # remain present but must not trigger a thread resolve.
    account = await _seed_mm_account(session, user_id)
    legacy_card = Card(
        user_id=account.user_id,
        source="legacy",
        source_id="legacy-1",
        track="todo",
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


async def test_dev_mock_anchor_reads_as_the_card_own_message(
    logged_in_client, app_with_session, session, user_id
) -> None:
    """Under the mock the saved post gets a body of its own, derived from its
    post id; the replies around it stay the mock's own. A refs-only card has no
    text to hand over."""
    from devtools.mattermost_dev import install as install_mm_mock

    acct = await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id, account_id=acct.id)
    install_mm_mock()

    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")

    assert r.status_code == 200, r.text
    messages = r.json()["messages"]
    saved = [m["message"] for m in messages if m["is_saved"]]
    assert len(saved) == 1
    assert "Dev-mock" not in saved[0]
    assert all("Dev-mock" in m["message"] for m in messages if not m["is_saved"])


async def test_thread_uses_nickname_when_no_first_or_last_name(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """A nickname-only author reads the same here as in the target picker."""
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id, post_id="post-saved", account_id=acct.id)

    thread = {
        "order": ["post-saved"],
        "posts": {
            "post-saved": {
                "id": "post-saved",
                "user_id": "u-nick",
                "message": "root",
                "create_at": 1_700_000_000_000,
                "root_id": "",
            },
        },
    }
    users = [
        {
            "id": "u-nick",
            "username": "nick",
            "first_name": "",
            "last_name": "",
            "nickname": "Nikkie",
        },
    ]
    _patch_mm_client(monkeypatch, thread, users)

    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 200, r.text
    assert r.json()["messages"][0]["author_display_name"] == "Nikkie"
