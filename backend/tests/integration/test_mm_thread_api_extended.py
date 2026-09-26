"""Extra coverage for waggle.api.mm_thread.

Existing test_mm_thread_api.py covers the happy path with reactions and
non-root saved posts. This file fills the defensive branches:

- _extract_reactions: non-list raw, non-dict items, missing/non-string emoji
  name, "mine" upgrade when already grouped.
- _extract_attachments: non-list files, non-dict items, missing id, non-int
  size, mime defaulting.
- mm_thread route:
  - Card with source="mattermost" but missing post_id (400)
  - verify_token raises MattermostTokenInvalidError (401)
  - verify_token raises generic Exception (my_id falls back to "")
  - get_thread raises MattermostTokenInvalidError (401)
  - get_thread raises generic Exception (502, type-name only in detail)
  - posts_map is not a dict (defaults to empty)
  - posts inside posts_map are not dicts (skipped)
  - get_users_by_ids raises MattermostTokenInvalidError (401)
  - get_users_by_ids raises generic Exception (users falls back to {})
  - thread.order is non-list / empty -> root_post_id falls back to saved
"""

from __future__ import annotations

import uuid
from typing import Any
from unittest.mock import AsyncMock

from waggle.api.mm_thread import (
    _EPOCH_ISO,
    _extract_attachments,
    _extract_reactions,
    _last_reply_at,
    _posted_at,
)
from waggle.config import get_settings
from waggle.crypto import encrypt_token
from waggle.integrations.mattermost import MattermostTokenInvalidError, MMUser
from waggle.models import Card, ConnectedAccount


async def _seed_mm_account(session, user_id: str) -> ConnectedAccount:
    secret = get_settings().secret_key.get_secret_value()
    account = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url="https://mm.example/api/v4",
        token_encrypted=encrypt_token("valid-token", secret),
        meta={"user_id": "u-me"},
        status="ok",
    )
    session.add(account)
    await session.commit()
    return account


async def _seed_mm_card(
    session, user_id: str, *, post_id: str = "post-1", account_id: str | None = None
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
            "message": "hello",
            "posted_at": "2025-01-01T10:00:00+00:00",
        },
    )
    session.add(card)
    await session.commit()
    return card


async def _seed_mm_card_without_post_id(
    session, user_id: str, *, account_id: str | None = None
) -> Card:
    """A Card with source=mattermost but source_data lacking post_id."""
    card = Card(
        user_id=user_id,
        account_id=account_id,
        source="mattermost",
        source_id="legacy-row",
        track="todo",
        position=100,
        source_data={"channel_id": "c1"},  # no post_id
    )
    session.add(card)
    await session.commit()
    return card


# ---------------------------------------------------------------------------
# _extract_reactions defensive branches (lines 42, 46, 49, 57)
# ---------------------------------------------------------------------------


def test_extract_reactions_returns_empty_for_non_list_raw() -> None:
    post = {"metadata": {"reactions": "not-a-list"}}
    assert _extract_reactions(post, my_id="me") == []


def test_extract_reactions_returns_empty_for_missing_metadata() -> None:
    assert _extract_reactions({}, my_id="me") == []


def test_extract_reactions_skips_non_dict_items() -> None:
    post = {"metadata": {"reactions": [["not", "a", "dict"], None, "string"]}}
    assert _extract_reactions(post, my_id="me") == []


def test_extract_reactions_skips_items_with_missing_or_non_string_emoji() -> None:
    post = {
        "metadata": {
            "reactions": [
                {"user_id": "x"},  # no emoji_name
                {"user_id": "x", "emoji_name": ""},  # empty
                {"user_id": "x", "emoji_name": 42},  # not a string
            ]
        }
    }
    assert _extract_reactions(post, my_id="me") == []


def test_extract_reactions_resolves_reactor_names_and_mine() -> None:
    post = {
        "metadata": {
            "reactions": [
                {"user_id": "u-sam", "emoji_name": "tada"},
                {"user_id": "me", "emoji_name": "tada"},
            ]
        }
    }
    users = {
        "u-sam": {
            "id": "u-sam",
            "username": "sam",
            "first_name": "Sam",
            "last_name": "Jansen",
            "last_picture_update": 7,
        },
        "me": {"id": "me", "username": "mij", "first_name": "Mij", "last_name": "Zelf"},
    }
    out = _extract_reactions(post, my_id="me", users=users)
    assert out == [
        {
            "emoji": "tada",
            "count": 2,
            "mine": True,
            "reactors": [
                {
                    "user_id": "u-sam",
                    "display_name": "Sam Jansen",
                    "username": "sam",
                    "avatar_version": 7,
                    "mine": False,
                },
                {
                    "user_id": "me",
                    "display_name": "Mij Zelf",
                    "username": "mij",
                    "avatar_version": 0,
                    "mine": True,
                },
            ],
        }
    ]


def test_extract_reactions_unknown_user_falls_back_to_empty() -> None:
    post = {"metadata": {"reactions": [{"user_id": "ghost", "emoji_name": "eyes"}]}}
    out = _extract_reactions(post, my_id="me", users={})
    assert out == [
        {
            "emoji": "eyes",
            "count": 1,
            "mine": False,
            "reactors": [
                {
                    "user_id": "ghost",
                    "display_name": "",
                    "username": "",
                    "avatar_version": 0,
                    "mine": False,
                }
            ],
        }
    ]


def test_extract_reactions_marks_mine_when_existing_group_then_my_reaction() -> None:
    """Two users react with same emoji - the second one is `me`. The grouping
    must upgrade `mine` from False to True (line 57)."""
    post = {
        "metadata": {
            "reactions": [
                {"user_id": "other", "emoji_name": "tada"},
                {"user_id": "me", "emoji_name": "tada"},
            ]
        }
    }
    out = _extract_reactions(post, my_id="me")
    assert out == [
        {
            "emoji": "tada",
            "count": 2,
            "mine": True,
            "reactors": [
                {
                    "user_id": "other",
                    "display_name": "",
                    "username": "",
                    "avatar_version": 0,
                    "mine": False,
                },
                {
                    "user_id": "me",
                    "display_name": "",
                    "username": "",
                    "avatar_version": 0,
                    "mine": True,
                },
            ],
        }
    ]


# ---------------------------------------------------------------------------
# _extract_attachments defensive branches (lines 66, 69-75)
# ---------------------------------------------------------------------------


def test_extract_attachments_returns_empty_for_non_list_files() -> None:
    post = {"metadata": {"files": "not-a-list"}}
    assert _extract_attachments(post) == []


def test_extract_attachments_returns_empty_for_missing_metadata() -> None:
    assert _extract_attachments({}) == []


def test_extract_attachments_skips_non_dict_entries() -> None:
    post = {"metadata": {"files": [None, "string", 42]}}
    assert _extract_attachments(post) == []


def test_extract_attachments_skips_entries_without_string_id() -> None:
    post = {
        "metadata": {
            "files": [
                {"name": "x"},  # no id
                {"id": 12345, "name": "y"},  # non-string id
                {"id": "", "name": "z"},  # empty id
            ]
        }
    }
    assert _extract_attachments(post) == []


def test_extract_attachments_treats_non_int_size_as_none() -> None:
    post = {
        "metadata": {
            "files": [
                {"id": "f1", "name": "a.png", "mime_type": "image/png", "size": "huge"},
            ]
        }
    }
    out = _extract_attachments(post)
    assert out == [
        {"id": "f1", "name": "a.png", "mime_type": "image/png", "size": None, "kind": "image"}
    ]


def test_extract_attachments_defaults_mime_to_empty_string() -> None:
    post = {"metadata": {"files": [{"id": "f1", "name": "x", "size": 10}]}}
    out = _extract_attachments(post)
    assert out[0]["mime_type"] == ""
    assert out[0]["size"] == 10


# ---------------------------------------------------------------------------
# Route: card 404, missing post_id, and the token/error fall-throughs
# ---------------------------------------------------------------------------


async def test_thread_returns_404_when_card_id_unknown_with_mm_linked(
    logged_in_client, session, user_id
) -> None:
    """An MM account is linked, but the card_id doesn't exist -> 404 (line 96).

    The existing test_thread_404_on_missing_card doesn't seed an account
    first, so it gets 404 from get_mm_client_for_user (not from the card
    lookup we're trying to cover here).
    """
    await _seed_mm_account(session, user_id)
    r = await logged_in_client.get(f"/api/mm/thread/{uuid.uuid4()}")
    assert r.status_code == 404
    assert r.json()["detail"] == "card not found"


async def test_thread_returns_400_when_card_has_no_post_id(
    logged_in_client, session, user_id
) -> None:
    """Card source=mattermost but source_data.post_id missing -> 400 (line 103)."""
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_mm_card_without_post_id(session, user_id, account_id=acct.id)
    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 400
    assert "post_id" in r.json()["detail"]


async def test_thread_verify_token_invalid_returns_401(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """verify_token raises MattermostTokenInvalidError -> 401 (line 109)."""
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id, account_id=acct.id)

    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.verify_token",
        AsyncMock(side_effect=MattermostTokenInvalidError("nope")),
        raising=True,
    )
    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 401
    assert "token invalid" in r.json()["detail"]


async def test_thread_verify_token_generic_error_falls_back_to_empty_my_id(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """verify_token raises non-token error -> my_id="" but flow continues (line 110-111)."""
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id, post_id="p-saved", account_id=acct.id)

    thread = {
        "order": ["p-saved"],
        "posts": {
            "p-saved": {
                "id": "p-saved",
                "user_id": "u",
                "message": "hi",
                "create_at": 1_700_000_000_000,
                "root_id": "",
                "metadata": {"reactions": [{"user_id": "u", "emoji_name": "tada"}]},
            }
        },
    }
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.verify_token",
        AsyncMock(side_effect=RuntimeError("transient")),
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.get_thread",
        AsyncMock(return_value=thread),
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.get_users_by_ids",
        AsyncMock(return_value={}),
        raising=True,
    )

    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 200
    body = r.json()
    # mine flag is False because my_id=""
    msg = body["messages"][0]
    assert msg["reactions"] == [
        {
            "emoji": "tada",
            "count": 1,
            "mine": False,
            "reactors": [
                {
                    "user_id": "u",
                    "display_name": "",
                    "username": "",
                    "avatar_version": 0,
                    "mine": False,
                }
            ],
        }
    ]


async def test_thread_get_thread_token_invalid_returns_401(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """get_thread raises MattermostTokenInvalidError -> 401 (line 115-116)."""
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id, account_id=acct.id)

    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.verify_token",
        AsyncMock(return_value=MMUser(id="me", username="me", display_name="Me")),
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.get_thread",
        AsyncMock(side_effect=MattermostTokenInvalidError("nope")),
        raising=True,
    )

    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 401


async def test_thread_get_thread_generic_error_returns_502_without_leaking_url(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """get_thread raises generic Exception -> 502 with type-name detail (line 117-120)."""
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id, account_id=acct.id)

    class CustomBoomError(Exception):
        pass

    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.verify_token",
        AsyncMock(return_value=MMUser(id="me", username="me", display_name="Me")),
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.get_thread",
        AsyncMock(side_effect=CustomBoomError("https://mm.example/secret-url")),
        raising=True,
    )

    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 502
    body = r.json()
    assert body["detail"] == "mattermost error: CustomBoomError"
    # Defense-in-depth: the upstream URL must not leak.
    assert "secret-url" not in r.text


async def test_thread_handles_non_dict_posts_map(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """thread.posts is not a dict -> defaults to {} (line 124)."""
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id, post_id="p-saved", account_id=acct.id)

    thread: dict[str, Any] = {"order": [], "posts": "not-a-dict"}
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.verify_token",
        AsyncMock(return_value=MMUser(id="me", username="me", display_name="Me")),
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.get_thread",
        AsyncMock(return_value=thread),
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.get_users_by_ids",
        AsyncMock(return_value={}),
        raising=True,
    )

    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 200
    body = r.json()
    assert body["messages"] == []
    # Empty thread -> root_post_id falls back to saved_post_id (line 152-153).
    assert body["root_post_id"] == "p-saved"
    assert body["saved_post_id"] == "p-saved"


async def test_thread_skips_non_dict_post_entries(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """posts dict has non-dict entries -> they're filtered out (lines 130, 158)."""
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id, post_id="p-saved", account_id=acct.id)

    thread = {
        "order": ["p-saved"],
        "posts": {
            # Non-dict entries must come FIRST so the root-finding loop hits
            # the `continue` branch at line 147 before settling on p-saved.
            "garbage-1": "not-a-dict",
            "garbage-2": None,
            "p-saved": {
                "id": "p-saved",
                "user_id": "u-x",
                "message": "real",
                "create_at": 1_700_000_000_000,
                "root_id": "",
            },
        },
    }
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.verify_token",
        AsyncMock(return_value=MMUser(id="me", username="me", display_name="Me")),
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.get_thread",
        AsyncMock(return_value=thread),
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.get_users_by_ids",
        AsyncMock(return_value={}),
        raising=True,
    )

    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 200
    body = r.json()
    assert len(body["messages"]) == 1
    assert body["messages"][0]["post_id"] == "p-saved"


async def test_thread_get_users_by_ids_token_invalid_returns_401(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """get_users_by_ids raises MattermostTokenInvalidError -> 401 (line 138-139)."""
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id, post_id="p-saved", account_id=acct.id)

    thread = {
        "order": ["p-saved"],
        "posts": {
            "p-saved": {
                "id": "p-saved",
                "user_id": "u-1",
                "message": "hi",
                "create_at": 1_700_000_000_000,
                "root_id": "",
            }
        },
    }
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.verify_token",
        AsyncMock(return_value=MMUser(id="me", username="me", display_name="Me")),
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.get_thread",
        AsyncMock(return_value=thread),
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.get_users_by_ids",
        AsyncMock(side_effect=MattermostTokenInvalidError("nope")),
        raising=True,
    )

    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 401


async def test_thread_get_users_by_ids_generic_error_falls_back_to_empty_users(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """get_users_by_ids raises generic error -> users={} (line 140-142)."""
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id, post_id="p-saved", account_id=acct.id)

    thread = {
        "order": ["p-saved"],
        "posts": {
            "p-saved": {
                "id": "p-saved",
                "user_id": "u-1",
                "message": "hi",
                "create_at": 1_700_000_000_000,
                "root_id": "",
            }
        },
    }
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.verify_token",
        AsyncMock(return_value=MMUser(id="me", username="me", display_name="Me")),
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.get_thread",
        AsyncMock(return_value=thread),
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.get_users_by_ids",
        AsyncMock(side_effect=ConnectionError("boom")),
        raising=True,
    )

    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 200
    body = r.json()
    msg = body["messages"][0]
    # users={} fallback -> author_username and display_name are empty strings.
    assert msg["author_username"] == ""
    assert msg["author_display_name"] == ""


async def test_thread_root_fallback_to_order_first_when_no_root_post(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """No post has empty root_id -> root falls back to first of order (line 152)."""
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id, post_id="p-saved", account_id=acct.id)

    # Both posts have non-empty root_id -> the loop never sets root_post_id.
    # Then the fallback to order[0] kicks in.
    thread = {
        "order": ["p-A", "p-saved"],
        "posts": {
            "p-saved": {
                "id": "p-saved",
                "user_id": "u",
                "message": "x",
                "create_at": 1_700_000_001_000,
                "root_id": "p-X",
            },
            "p-A": {
                "id": "p-A",
                "user_id": "u",
                "message": "y",
                "create_at": 1_700_000_000_000,
                "root_id": "p-X",
            },
        },
    }
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.verify_token",
        AsyncMock(return_value=MMUser(id="me", username="me", display_name="Me")),
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.get_thread",
        AsyncMock(return_value=thread),
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.get_users_by_ids",
        AsyncMock(return_value={}),
        raising=True,
    )

    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 200
    body = r.json()
    assert body["root_post_id"] == "p-A"


async def test_thread_current_user_present_without_my_activity(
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
                "user_id": "someone-else",
                "root_id": "",
                "message": "hi",
                "create_at": 1_700_000_000_000,
            }
        },
    }

    from waggle.integrations import mattermost as mm_module
    from waggle.integrations.mattermost import MMUser

    async def fake_thread(self, post_id: str):
        return thread

    async def fake_users_by_ids(self, ids):
        pool = {
            "me-user": {
                "id": "me-user",
                "username": "mij",
                "first_name": "Mij",
                "last_name": "Zelf",
                "last_picture_update": 9,
            },
            "someone-else": {"id": "someone-else", "username": "ander"},
        }
        return {k: v for k, v in pool.items() if k in set(ids)}

    async def fake_verify(self) -> MMUser:
        return MMUser(id="me-user", username="mij", display_name="Mij Zelf")

    monkeypatch.setattr(mm_module.MattermostClient, "get_thread", fake_thread)
    monkeypatch.setattr(mm_module.MattermostClient, "get_users_by_ids", fake_users_by_ids)
    monkeypatch.setattr(mm_module.MattermostClient, "verify_token", fake_verify)

    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 200, r.text
    assert r.json()["current_user"] == {
        "user_id": "me-user",
        "display_name": "Mij Zelf",
        "username": "mij",
        "avatar_version": 9,
        "mine": True,
    }


async def test_thread_root_fallback_to_saved_when_order_missing(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """Posts present but order is non-list -> root_post_id falls back to saved (line 153)."""
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id, post_id="p-saved", account_id=acct.id)

    thread = {
        "order": "not-a-list",
        "posts": {
            "p-saved": {
                "id": "p-saved",
                "user_id": "u",
                "message": "x",
                "create_at": 1_700_000_000_000,
                "root_id": "p-X",
            },
        },
    }
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.verify_token",
        AsyncMock(return_value=MMUser(id="me", username="me", display_name="Me")),
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.get_thread",
        AsyncMock(return_value=thread),
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.get_users_by_ids",
        AsyncMock(return_value={}),
        raising=True,
    )

    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 200
    assert r.json()["root_post_id"] == "p-saved"


# ---------------------------------------------------------------------------
# Non-dict metadata: `metadata` is a container like `files` and `reactions`,
# and without the same guard `.get` on it raises AttributeError.
# ---------------------------------------------------------------------------


def test_extract_reactions_returns_empty_for_non_dict_metadata() -> None:
    assert _extract_reactions({"metadata": ["nope"]}, my_id="me") == []
    assert _extract_reactions({"metadata": "nope"}, my_id="me") == []


def test_extract_attachments_returns_empty_for_non_dict_metadata() -> None:
    assert _extract_attachments({"metadata": ["nope"]}) == []
    assert _extract_attachments({"metadata": "nope"}) == []


async def test_thread_survives_non_dict_metadata_on_a_post(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """The user-id collection loop reads metadata.reactions too."""
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id, post_id="p-saved", account_id=acct.id)

    thread = {
        "order": ["p-saved"],
        "posts": {
            "p-saved": {
                "id": "p-saved",
                "user_id": "u",
                "message": "hi",
                "create_at": 1_700_000_000_000,
                "root_id": "",
                "metadata": ["not-an-object"],
            }
        },
    }
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.verify_token",
        AsyncMock(return_value=MMUser(id="me", username="me", display_name="Me")),
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.get_thread",
        AsyncMock(return_value=thread),
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.get_users_by_ids",
        AsyncMock(return_value={}),
        raising=True,
    )

    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 200
    msg = r.json()["messages"][0]
    assert msg["reactions"] == []
    assert msg["attachments"] == []


# ---------------------------------------------------------------------------
# my_id: MMUser.id is whatever /users/me sent, and the response model
# requires a string.
# ---------------------------------------------------------------------------


async def test_thread_non_string_mm_user_id_becomes_empty_string(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id, post_id="p-saved", account_id=acct.id)

    thread = {
        "order": ["p-saved"],
        "posts": {
            "p-saved": {
                "id": "p-saved",
                "user_id": "u",
                "message": "hi",
                "create_at": 1_700_000_000_000,
                "root_id": "",
            }
        },
    }
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.verify_token",
        AsyncMock(return_value=MMUser(id=42, username="me", display_name="Me")),  # type: ignore[arg-type]
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.get_thread",
        AsyncMock(return_value=thread),
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.get_users_by_ids",
        AsyncMock(return_value={}),
        raising=True,
    )

    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 200
    assert r.json()["current_user"]["user_id"] == ""


# ---------------------------------------------------------------------------
# _posted_at: a negative create_at is truthy and in range, so without an
# explicit > 0 it would sort ahead of every real post.
# ---------------------------------------------------------------------------


def test_posted_at_treats_negative_timestamp_as_unknown() -> None:
    assert _posted_at({"create_at": -1}) == (_EPOCH_ISO, None)


# ---------------------------------------------------------------------------
# _last_reply_at: MM leaves it out at 0, and a value it cannot represent must
# not take the window down with it.
# ---------------------------------------------------------------------------


def test_last_reply_at_is_iso_utc() -> None:
    assert _last_reply_at({"last_reply_at": 1_700_000_000_000}) == "2023-11-14T22:13:20+00:00"


def test_last_reply_at_is_none_when_absent_zero_or_unusable() -> None:
    assert _last_reply_at({}) is None
    assert _last_reply_at({"last_reply_at": 0}) is None
    assert _last_reply_at({"last_reply_at": "1700000000000"}) is None
    assert _last_reply_at({"last_reply_at": 10**30}) is None
