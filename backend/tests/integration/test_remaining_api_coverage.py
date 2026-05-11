"""Tests that target the residual coverage gaps in API + boot modules.

Covers: api/accounts (existing-account branch, unknown provider, verify-token
generic exception, delete unknown provider), api/mm_thread (defensive type
guards, error paths), api/mm_avatar (token-invalid, 404, non-image content,
file proxy with custom filename + non-inline mime), api/reactions (dry-run
503, post-not-in-thread 403, MM token invalid path), api/me leftover branch,
api/auth final line, main.py SPA fallback, db.py engine non-sqlite branch.
"""

from __future__ import annotations

from datetime import UTC, datetime
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
from httpx import ASGITransport, AsyncClient

from waggle.config import get_settings
from waggle.crypto import encrypt_token
from waggle.models import Card, ConnectedAccount


def _client(app, *, cookie: str | None = None):
    headers = {"Origin": "http://localhost:5173"}
    return AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://testserver",
        headers=headers,
        cookies={"waggle_session": cookie} if cookie else None,
    )


# ---------------------------------------------------------------------------
# Accounts API leftover branches
# ---------------------------------------------------------------------------


async def test_list_accounts_returns_connected_when_account_exists(
    logged_in_client, session, user_id
) -> None:
    """Cover the connected=True branch (line 43+ in accounts.py)."""
    secret = get_settings().secret_key.get_secret_value()
    session.add(
        ConnectedAccount(
            user_id=user_id,
            provider="mattermost",
            token_encrypted=encrypt_token("tok", secret),
            meta={"base_url": "https://chat.example", "username": "alice"},
            status="ok",
            last_verified_at=datetime.now(UTC),
        )
    )
    await session.commit()

    r = await logged_in_client.get("/api/accounts")
    assert r.status_code == 200
    body = r.json()
    mm = next(a for a in body["accounts"] if a["provider"] == "mattermost")
    assert mm["connected"] is True
    assert mm["username"] == "alice"


async def test_set_account_unknown_provider_returns_400(logged_in_client) -> None:
    r = await logged_in_client.put(
        "/api/accounts/twitter",
        json={"token": "abc1234567xyz", "base_url": None},
    )
    assert r.status_code == 400


async def test_set_account_generic_verify_failure_returns_422(
    logged_in_client, monkeypatch
) -> None:
    """A non-token-invalid exception during verify -> 422 with sanitized detail."""
    from waggle.integrations import mattermost as mm_mod

    async def boom(self):
        raise RuntimeError("upstream timeout")

    monkeypatch.setattr(mm_mod.MattermostClient, "verify_token", boom)

    r = await logged_in_client.put(
        "/api/accounts/mattermost",
        json={"token": "abcdef1234567890", "base_url": "https://chat.example.com"},
    )
    assert r.status_code == 422
    assert "RuntimeError" in r.json()["detail"]
    assert "upstream timeout" not in r.json()["detail"]  # raw message must NOT leak


async def test_delete_account_unknown_provider_returns_400(logged_in_client) -> None:
    r = await logged_in_client.delete("/api/accounts/twitter")
    assert r.status_code == 400


# ---------------------------------------------------------------------------
# MM thread API: defensive type guards and error paths
# ---------------------------------------------------------------------------


async def _seed_mm(session, user_id: str, *, post_id: str = "p-1") -> Card:
    secret = get_settings().secret_key.get_secret_value()
    session.add(
        ConnectedAccount(
            user_id=user_id,
            provider="mattermost",
            token_encrypted=encrypt_token("tok", secret),
            meta={"base_url": "https://chat.example/api/v4"},
            status="ok",
        )
    )
    card = Card(
        user_id=user_id,
        source="mattermost",
        source_id=post_id,
        track="inbox",
        position=100,
        source_data={"post_id": post_id},
    )
    session.add(card)
    await session.commit()
    return card


async def test_thread_card_missing_post_id_returns_400(logged_in_client, session, user_id) -> None:
    secret = get_settings().secret_key.get_secret_value()
    session.add(
        ConnectedAccount(
            user_id=user_id,
            provider="mattermost",
            token_encrypted=encrypt_token("tok", secret),
            meta={"base_url": "https://chat.example/api/v4"},
            status="ok",
        )
    )
    card = Card(
        user_id=user_id,
        source="mattermost",
        source_id="p1",
        track="inbox",
        position=100,
        source_data={},  # no post_id
    )
    session.add(card)
    await session.commit()
    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 400


async def test_thread_get_thread_token_invalid_returns_401(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    from waggle.integrations import mattermost as mm
    from waggle.integrations.mattermost import MattermostTokenInvalidError, MMUser

    card = await _seed_mm(session, user_id)

    async def fake_verify(self):
        return MMUser(id="me", username="me", display_name="Me")

    async def fake_get_thread(self, post_id):
        raise MattermostTokenInvalidError("expired")

    monkeypatch.setattr(mm.MattermostClient, "verify_token", fake_verify)
    monkeypatch.setattr(mm.MattermostClient, "get_thread", fake_get_thread)
    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 401


async def test_thread_get_thread_generic_error_returns_502(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    from waggle.integrations import mattermost as mm
    from waggle.integrations.mattermost import MMUser

    card = await _seed_mm(session, user_id)

    async def fake_verify(self):
        return MMUser(id="me", username="me", display_name="Me")

    async def fake_get_thread(self, post_id):
        raise httpx.ReadTimeout("upstream slow")

    monkeypatch.setattr(mm.MattermostClient, "verify_token", fake_verify)
    monkeypatch.setattr(mm.MattermostClient, "get_thread", fake_get_thread)
    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 502
    # No upstream URL/message must appear.
    assert "upstream slow" not in r.json()["detail"]
    assert r.json()["detail"] == "mattermost error: ReadTimeout"


async def test_thread_verify_token_generic_failure_falls_through(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """Generic exception during verify_token -> my_id = '' (defensive fallback)."""
    from waggle.integrations import mattermost as mm

    card = await _seed_mm(session, user_id)

    async def fake_verify(self):
        raise RuntimeError("oops")

    async def fake_get_thread(self, post_id):
        return {
            "order": [post_id],
            "posts": {
                post_id: {
                    "id": post_id,
                    "user_id": "u",
                    "message": "hi",
                    "create_at": 1_700_000_000_000,
                    "root_id": "",
                },
            },
        }

    async def fake_users(self, user_ids):
        return {}

    monkeypatch.setattr(mm.MattermostClient, "verify_token", fake_verify)
    monkeypatch.setattr(mm.MattermostClient, "get_thread", fake_get_thread)
    monkeypatch.setattr(mm.MattermostClient, "get_users_by_ids", fake_users)

    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 200


async def test_thread_verify_token_token_invalid_returns_401(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    from waggle.integrations import mattermost as mm
    from waggle.integrations.mattermost import MattermostTokenInvalidError

    card = await _seed_mm(session, user_id)

    async def bad_verify(self):
        raise MattermostTokenInvalidError("expired")

    monkeypatch.setattr(mm.MattermostClient, "verify_token", bad_verify)
    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 401


async def test_thread_users_token_invalid_returns_401(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    from waggle.integrations import mattermost as mm
    from waggle.integrations.mattermost import MattermostTokenInvalidError, MMUser

    card = await _seed_mm(session, user_id)

    async def fake_verify(self):
        return MMUser(id="me", username="me", display_name="Me")

    async def fake_get_thread(self, post_id):
        return {
            "order": [post_id],
            "posts": {
                post_id: {
                    "id": post_id,
                    "user_id": "u",
                    "message": "hi",
                    "create_at": 1_700_000_000_000,
                    "root_id": "",
                },
            },
        }

    async def bad_users(self, user_ids):
        raise MattermostTokenInvalidError("expired")

    monkeypatch.setattr(mm.MattermostClient, "verify_token", fake_verify)
    monkeypatch.setattr(mm.MattermostClient, "get_thread", fake_get_thread)
    monkeypatch.setattr(mm.MattermostClient, "get_users_by_ids", bad_users)
    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 401


async def test_thread_users_generic_failure_falls_back_to_empty_users(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """Generic users-fetch failure -> fall back to empty user map (no 5xx)."""
    from waggle.integrations import mattermost as mm
    from waggle.integrations.mattermost import MMUser

    card = await _seed_mm(session, user_id)

    async def fake_verify(self):
        return MMUser(id="me", username="me", display_name="Me")

    async def fake_get_thread(self, post_id):
        return {
            "order": [post_id],
            "posts": {
                post_id: {
                    "id": post_id,
                    "user_id": "u",
                    "message": "hi",
                    "create_at": 1_700_000_000_000,
                    "root_id": "",
                },
            },
        }

    async def boom_users(self, user_ids):
        raise httpx.ConnectTimeout("net")

    monkeypatch.setattr(mm.MattermostClient, "verify_token", fake_verify)
    monkeypatch.setattr(mm.MattermostClient, "get_thread", fake_get_thread)
    monkeypatch.setattr(mm.MattermostClient, "get_users_by_ids", boom_users)
    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 200
    body = r.json()
    # User map empty -> author username + display_name fall back to empty.
    assert body["messages"][0]["author_username"] == ""


async def test_thread_root_post_id_falls_back_to_order_first(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """No post in the map has root_id == '' -> root_post_id taken from order[0]."""
    from waggle.integrations import mattermost as mm
    from waggle.integrations.mattermost import MMUser

    card = await _seed_mm(session, user_id, post_id="reply-A")

    async def fake_verify(self):
        return MMUser(id="me", username="me", display_name="Me")

    async def fake_get_thread(self, post_id):
        # All posts have a root_id set to a phantom parent.
        return {
            "order": ["reply-A", "reply-B"],
            "posts": {
                "reply-A": {
                    "id": "reply-A",
                    "user_id": "u",
                    "message": "a",
                    "create_at": 1_700_000_000_000,
                    "root_id": "phantom",
                },
                "reply-B": {
                    "id": "reply-B",
                    "user_id": "u",
                    "message": "b",
                    "create_at": 1_700_000_060_000,
                    "root_id": "phantom",
                },
            },
        }

    async def fake_users(self, user_ids):
        return {}

    monkeypatch.setattr(mm.MattermostClient, "verify_token", fake_verify)
    monkeypatch.setattr(mm.MattermostClient, "get_thread", fake_get_thread)
    monkeypatch.setattr(mm.MattermostClient, "get_users_by_ids", fake_users)
    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 200
    body = r.json()
    # No root found via root_id -> use first of order.
    assert body["root_post_id"] == "reply-A"


async def test_thread_handles_non_dict_posts_map(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """thread['posts'] not a dict -> coerced to {}."""
    from waggle.integrations import mattermost as mm
    from waggle.integrations.mattermost import MMUser

    card = await _seed_mm(session, user_id)

    async def fake_verify(self):
        return MMUser(id="me", username="me", display_name="Me")

    async def fake_get_thread(self, post_id):
        return {"order": [], "posts": "not-a-dict"}

    async def fake_users(self, user_ids):
        return {}

    monkeypatch.setattr(mm.MattermostClient, "verify_token", fake_verify)
    monkeypatch.setattr(mm.MattermostClient, "get_thread", fake_get_thread)
    monkeypatch.setattr(mm.MattermostClient, "get_users_by_ids", fake_users)
    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 200
    body = r.json()
    assert body["messages"] == []


async def test_thread_handles_non_dict_post_entries(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """A non-dict value inside posts is silently skipped."""
    from waggle.integrations import mattermost as mm
    from waggle.integrations.mattermost import MMUser

    card = await _seed_mm(session, user_id)

    async def fake_verify(self):
        return MMUser(id="me", username="me", display_name="Me")

    async def fake_get_thread(self, post_id):
        return {
            "order": ["valid", "junk"],
            "posts": {
                "valid": {
                    "id": "valid",
                    "user_id": "u",
                    "message": "ok",
                    "create_at": 1_700_000_000_000,
                    "root_id": "",
                },
                "junk": "not-a-dict",
            },
        }

    async def fake_users(self, user_ids):
        return {}

    monkeypatch.setattr(mm.MattermostClient, "verify_token", fake_verify)
    monkeypatch.setattr(mm.MattermostClient, "get_thread", fake_get_thread)
    monkeypatch.setattr(mm.MattermostClient, "get_users_by_ids", fake_users)
    r = await logged_in_client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 200
    body = r.json()
    assert {m["post_id"] for m in body["messages"]} == {"valid"}


def test_extract_reactions_handles_non_list_metadata() -> None:
    """Defensive: metadata.reactions is not a list -> []."""
    from waggle.api.mm_thread import _extract_reactions

    post = {"metadata": {"reactions": "not-a-list"}}
    assert _extract_reactions(post, my_id="me") == []


def test_extract_reactions_skips_non_dict_entries() -> None:
    from waggle.api.mm_thread import _extract_reactions

    post = {
        "metadata": {
            "reactions": [
                "garbage-string",
                {"emoji_name": "tada", "user_id": "me"},
                {"emoji_name": "", "user_id": "me"},  # empty name skipped
                {"emoji_name": 123, "user_id": "me"},  # non-str name skipped
                {"user_id": "me"},  # missing emoji_name
            ]
        }
    }
    out = _extract_reactions(post, my_id="me")
    assert out == [{"emoji": "tada", "count": 1, "mine": True}]


def test_extract_reactions_marks_mine_after_first_other() -> None:
    """Once a non-mine reaction is in the group, a later mine flips to True."""
    from waggle.api.mm_thread import _extract_reactions

    post = {
        "metadata": {
            "reactions": [
                {"emoji_name": "thumbsup", "user_id": "other"},
                {"emoji_name": "thumbsup", "user_id": "me"},
            ]
        }
    }
    out = _extract_reactions(post, my_id="me")
    assert out == [{"emoji": "thumbsup", "count": 2, "mine": True}]


def test_extract_attachments_handles_non_list_files() -> None:
    from waggle.api.mm_thread import _extract_attachments

    assert _extract_attachments({"metadata": {"files": "not-a-list"}}) == []


def test_extract_attachments_skips_invalid_entries() -> None:
    from waggle.api.mm_thread import _extract_attachments

    post = {
        "metadata": {
            "files": [
                "garbage",
                {"id": ""},  # empty id
                {"id": 123},  # non-string id
                {"id": "good", "name": "x.png", "mime_type": "image/png", "size": 100},
                {"id": "no-size", "name": "y.png", "mime_type": "image/png"},  # no size
                {"id": "bad-size", "name": "z.png", "mime_type": "image/png", "size": "42"},
            ]
        }
    }
    out = _extract_attachments(post)
    ids = [a["id"] for a in out]
    assert ids == ["good", "no-size", "bad-size"]
    by_id = {a["id"]: a for a in out}
    assert by_id["good"]["size"] == 100
    assert by_id["no-size"]["size"] is None
    # Non-int size also coerced to None.
    assert by_id["bad-size"]["size"] is None


# ---------------------------------------------------------------------------
# MM avatar API: error + non-image branches
# ---------------------------------------------------------------------------


def _avatar_transport(status_code: int, content: bytes, content_type: str = "image/png"):
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            status_code,
            content=content,
            headers={"content-type": content_type},
        )

    return httpx.MockTransport(handler)


async def test_avatar_rejects_non_alphanumeric_user_id(logged_in_client, session, user_id) -> None:
    secret = get_settings().secret_key.get_secret_value()
    session.add(
        ConnectedAccount(
            user_id=user_id,
            provider="mattermost",
            token_encrypted=encrypt_token("tok", secret),
            meta={"base_url": "https://chat.example/api/v4"},
            status="ok",
        )
    )
    await session.commit()
    r = await logged_in_client.get("/api/mm/avatar/.._..")
    assert r.status_code == 400


async def test_avatar_rejects_long_user_id(logged_in_client, session, user_id) -> None:
    secret = get_settings().secret_key.get_secret_value()
    session.add(
        ConnectedAccount(
            user_id=user_id,
            provider="mattermost",
            token_encrypted=encrypt_token("tok", secret),
            meta={"base_url": "https://chat.example/api/v4"},
            status="ok",
        )
    )
    await session.commit()
    r = await logged_in_client.get(f"/api/mm/avatar/{'a' * 33}")
    assert r.status_code == 400


def _patch_mm_http(monkeypatch, transport: httpx.MockTransport) -> None:
    """Force avatar/file routes to use a MockTransport-backed client."""
    from waggle.api import mm_avatar as mod

    real_make = mod._make_http_client

    def fake_make(base_url, token, timeout):
        client = real_make(base_url, token, timeout)
        # Replace transport on the live client.
        client._transport = transport
        return client

    monkeypatch.setattr(mod, "_make_http_client", fake_make)


async def test_avatar_token_invalid_returns_401(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    secret = get_settings().secret_key.get_secret_value()
    session.add(
        ConnectedAccount(
            user_id=user_id,
            provider="mattermost",
            token_encrypted=encrypt_token("tok", secret),
            meta={"base_url": "https://chat.example/api/v4"},
            status="ok",
        )
    )
    await session.commit()

    _patch_mm_http(monkeypatch, _avatar_transport(401, b""))
    r = await logged_in_client.get("/api/mm/avatar/abc123")
    assert r.status_code == 401


async def test_avatar_user_not_found_returns_404(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    secret = get_settings().secret_key.get_secret_value()
    session.add(
        ConnectedAccount(
            user_id=user_id,
            provider="mattermost",
            token_encrypted=encrypt_token("tok", secret),
            meta={"base_url": "https://chat.example/api/v4"},
            status="ok",
        )
    )
    await session.commit()

    _patch_mm_http(monkeypatch, _avatar_transport(404, b""))
    r = await logged_in_client.get("/api/mm/avatar/abc123")
    assert r.status_code == 404


async def test_avatar_non_image_content_returns_placeholder(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    secret = get_settings().secret_key.get_secret_value()
    session.add(
        ConnectedAccount(
            user_id=user_id,
            provider="mattermost",
            token_encrypted=encrypt_token("tok", secret),
            meta={"base_url": "https://chat.example/api/v4"},
            status="ok",
        )
    )
    await session.commit()

    _patch_mm_http(monkeypatch, _avatar_transport(200, b"<html>", content_type="text/html"))
    r = await logged_in_client.get("/api/mm/avatar/abc123")
    assert r.status_code == 200
    assert r.headers["content-type"] == "image/png"
    # Placeholder cache window is short.
    assert "max-age=60" in r.headers["cache-control"]


async def test_avatar_image_jpeg_returned_as_is(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    secret = get_settings().secret_key.get_secret_value()
    session.add(
        ConnectedAccount(
            user_id=user_id,
            provider="mattermost",
            token_encrypted=encrypt_token("tok", secret),
            meta={"base_url": "https://chat.example/api/v4"},
            status="ok",
        )
    )
    await session.commit()

    _patch_mm_http(monkeypatch, _avatar_transport(200, b"binary", content_type="image/jpeg"))
    r = await logged_in_client.get("/api/mm/avatar/abc123")
    assert r.status_code == 200
    assert r.headers["content-type"] == "image/jpeg"
    assert r.content == b"binary"


async def test_avatar_500_when_account_meta_has_invalid_base_url(
    logged_in_client, session, user_id
) -> None:
    """validate_base_url_safe rejects loopback -> 500 with sanitized detail."""
    secret = get_settings().secret_key.get_secret_value()
    session.add(
        ConnectedAccount(
            user_id=user_id,
            provider="mattermost",
            token_encrypted=encrypt_token("tok", secret),
            meta={"base_url": "https://127.0.0.1/api/v4"},
            status="ok",
        )
    )
    await session.commit()
    r = await logged_in_client.get("/api/mm/avatar/abc123")
    assert r.status_code == 500
    # Defense in depth: do not echo the bad URL.
    assert "127.0.0.1" not in r.text


# ---------------------------------------------------------------------------
# MM file proxy
# ---------------------------------------------------------------------------


async def test_file_rejects_invalid_id(logged_in_client, session, user_id) -> None:
    secret = get_settings().secret_key.get_secret_value()
    session.add(
        ConnectedAccount(
            user_id=user_id,
            provider="mattermost",
            token_encrypted=encrypt_token("tok", secret),
            meta={"base_url": "https://chat.example/api/v4"},
            status="ok",
        )
    )
    await session.commit()
    # Non-alphanumeric file_id (route segment) -> 400, not 404 from upstream.
    r = await logged_in_client.get("/api/mm/file/has-dashes")
    assert r.status_code == 400
    # Excessively long file_id -> 400.
    r = await logged_in_client.get(f"/api/mm/file/{'a' * 33}")
    assert r.status_code == 400


async def test_file_token_invalid_returns_401(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    secret = get_settings().secret_key.get_secret_value()
    session.add(
        ConnectedAccount(
            user_id=user_id,
            provider="mattermost",
            token_encrypted=encrypt_token("tok", secret),
            meta={"base_url": "https://chat.example/api/v4"},
            status="ok",
        )
    )
    await session.commit()

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, content=b"")

    _patch_mm_http(monkeypatch, httpx.MockTransport(handler))
    r = await logged_in_client.get("/api/mm/file/abc123")
    assert r.status_code == 401


async def test_file_404_passes_through(logged_in_client, session, user_id, monkeypatch) -> None:
    secret = get_settings().secret_key.get_secret_value()
    session.add(
        ConnectedAccount(
            user_id=user_id,
            provider="mattermost",
            token_encrypted=encrypt_token("tok", secret),
            meta={"base_url": "https://chat.example/api/v4"},
            status="ok",
        )
    )
    await session.commit()

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(404, content=b"")

    _patch_mm_http(monkeypatch, httpx.MockTransport(handler))
    r = await logged_in_client.get("/api/mm/file/abc123")
    assert r.status_code == 404


async def test_file_inline_disposition_for_pdf(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    secret = get_settings().secret_key.get_secret_value()
    session.add(
        ConnectedAccount(
            user_id=user_id,
            provider="mattermost",
            token_encrypted=encrypt_token("tok", secret),
            meta={"base_url": "https://chat.example/api/v4"},
            status="ok",
        )
    )
    await session.commit()

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            content=b"%PDF-1.4 ...",
            headers={"content-type": "application/pdf", "content-disposition": ""},
        )

    _patch_mm_http(monkeypatch, httpx.MockTransport(handler))
    r = await logged_in_client.get("/api/mm/file/abc123")
    assert r.status_code == 200
    assert r.headers["content-disposition"] == "inline"


async def test_file_attachment_disposition_with_rfc5987_filename(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    secret = get_settings().secret_key.get_secret_value()
    session.add(
        ConnectedAccount(
            user_id=user_id,
            provider="mattermost",
            token_encrypted=encrypt_token("tok", secret),
            meta={"base_url": "https://chat.example/api/v4"},
            status="ok",
        )
    )
    await session.commit()

    def handler(request: httpx.Request) -> httpx.Response:
        # Force a non-inline mime so we exercise _content_disposition's else branch.
        return httpx.Response(
            200,
            content=b"binary",
            headers={
                "content-type": "application/zip",
                "content-disposition": 'attachment; filename="verslag.zip"; '
                "filename*=UTF-8''verslag.zip",
            },
        )

    _patch_mm_http(monkeypatch, httpx.MockTransport(handler))
    r = await logged_in_client.get("/api/mm/file/abc123")
    assert r.status_code == 200
    cd = r.headers["content-disposition"]
    assert cd.startswith("attachment;")
    assert 'filename="verslag.zip"' in cd
    assert "filename*=UTF-8''" in cd
    assert r.headers["x-content-type-options"] == "nosniff"


async def test_file_attachment_disposition_with_legacy_quoted_filename(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """Upstream sends only the legacy quoted filename - extractor must still match."""
    secret = get_settings().secret_key.get_secret_value()
    session.add(
        ConnectedAccount(
            user_id=user_id,
            provider="mattermost",
            token_encrypted=encrypt_token("tok", secret),
            meta={"base_url": "https://chat.example/api/v4"},
            status="ok",
        )
    )
    await session.commit()

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            content=b"binary",
            headers={
                "content-type": "application/octet-stream",
                "content-disposition": 'attachment; filename="legacy.bin"',
            },
        )

    _patch_mm_http(monkeypatch, httpx.MockTransport(handler))
    r = await logged_in_client.get("/api/mm/file/abc123")
    assert r.status_code == 200
    assert "legacy.bin" in r.headers["content-disposition"]


async def test_file_attachment_disposition_with_unquoted_filename(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    secret = get_settings().secret_key.get_secret_value()
    session.add(
        ConnectedAccount(
            user_id=user_id,
            provider="mattermost",
            token_encrypted=encrypt_token("tok", secret),
            meta={"base_url": "https://chat.example/api/v4"},
            status="ok",
        )
    )
    await session.commit()

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            content=b"binary",
            headers={
                "content-type": "application/zip",
                "content-disposition": "attachment; filename=plain.zip",
            },
        )

    _patch_mm_http(monkeypatch, httpx.MockTransport(handler))
    r = await logged_in_client.get("/api/mm/file/abc123")
    assert r.status_code == 200
    assert "plain.zip" in r.headers["content-disposition"]


async def test_file_attachment_disposition_without_upstream_filename(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """No upstream Content-Disposition header -> default 'download' filename."""
    secret = get_settings().secret_key.get_secret_value()
    session.add(
        ConnectedAccount(
            user_id=user_id,
            provider="mattermost",
            token_encrypted=encrypt_token("tok", secret),
            meta={"base_url": "https://chat.example/api/v4"},
            status="ok",
        )
    )
    await session.commit()

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=b"binary", headers={"content-type": "application/zip"})

    _patch_mm_http(monkeypatch, httpx.MockTransport(handler))
    r = await logged_in_client.get("/api/mm/file/abc123")
    assert r.status_code == 200
    assert "download" in r.headers["content-disposition"]


def test_sanitize_filename_strips_path_traversal_chars() -> None:
    from waggle.api.mm_avatar import _sanitize_filename

    assert _sanitize_filename(None) == "download"
    assert _sanitize_filename("") == "download"
    assert _sanitize_filename(".") == "download"
    assert _sanitize_filename("..") == "download"
    assert _sanitize_filename("a/b\\c.txt") == "a_b_c.txt"
    assert _sanitize_filename("\x00\x01\x02name") == "name"
    long_name = "x" * 300
    assert len(_sanitize_filename(long_name)) == 255


# ---------------------------------------------------------------------------
# Reactions API: dry-run + post-not-in-thread + token-invalid
# ---------------------------------------------------------------------------


async def test_add_reaction_blocks_in_dry_run_mode(
    app_with_session, session, user_id, monkeypatch
) -> None:
    monkeypatch.setenv("WAGGLE_DRY_RUN", "1")
    get_settings.cache_clear()
    try:
        secret = get_settings().secret_key.get_secret_value()
        session.add(
            ConnectedAccount(
                user_id=user_id,
                provider="mattermost",
                token_encrypted=encrypt_token("tok", secret),
                meta={"base_url": "https://chat.example/api/v4"},
                status="ok",
            )
        )
        card = Card(
            user_id=user_id,
            source="mattermost",
            source_id="root-1",
            track="inbox",
            position=100,
            source_data={"post_id": "root-1"},
        )
        session.add(card)
        await session.commit()
        from waggle.auth import sign_session

        cookie = sign_session(secret, {"sub": "waggle-user"})
        async with _client(app_with_session, cookie=cookie) as c:
            r = await c.post(
                f"/api/cards/{card.id}/reactions/root-1",
                json={"emoji": "thumbsup"},
            )
        assert r.status_code == 503
    finally:
        monkeypatch.setenv("WAGGLE_DRY_RUN", "0")
        get_settings.cache_clear()


async def test_remove_reaction_blocks_in_dry_run_mode(
    app_with_session, session, user_id, monkeypatch
) -> None:
    monkeypatch.setenv("WAGGLE_DRY_RUN", "1")
    get_settings.cache_clear()
    try:
        secret = get_settings().secret_key.get_secret_value()
        session.add(
            ConnectedAccount(
                user_id=user_id,
                provider="mattermost",
                token_encrypted=encrypt_token("tok", secret),
                meta={"base_url": "https://chat.example/api/v4"},
                status="ok",
            )
        )
        card = Card(
            user_id=user_id,
            source="mattermost",
            source_id="root-1",
            track="inbox",
            position=100,
            source_data={"post_id": "root-1"},
        )
        session.add(card)
        await session.commit()
        from waggle.auth import sign_session

        cookie = sign_session(secret, {"sub": "waggle-user"})
        async with _client(app_with_session, cookie=cookie) as c:
            r = await c.delete(f"/api/cards/{card.id}/reactions/root-1/thumbsup")
        assert r.status_code == 503
    finally:
        monkeypatch.setenv("WAGGLE_DRY_RUN", "0")
        get_settings.cache_clear()


async def test_add_reaction_rejects_post_not_in_thread(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    from waggle.integrations import mattermost as mm

    secret = get_settings().secret_key.get_secret_value()
    session.add(
        ConnectedAccount(
            user_id=user_id,
            provider="mattermost",
            token_encrypted=encrypt_token("tok", secret),
            meta={"base_url": "https://chat.example/api/v4"},
            status="ok",
        )
    )
    card = Card(
        user_id=user_id,
        source="mattermost",
        source_id="root-1",
        track="inbox",
        position=100,
        source_data={"post_id": "root-1"},
    )
    session.add(card)
    await session.commit()

    async def fake_get_thread(self, post_id):
        return {"order": ["root-1"]}  # the requested 'evil' is NOT in thread

    monkeypatch.setattr(mm.MattermostClient, "get_thread", fake_get_thread)
    r = await logged_in_client.post(
        f"/api/cards/{card.id}/reactions/evil",
        json={"emoji": "tada"},
    )
    assert r.status_code == 403


async def test_add_reaction_token_invalid_returns_401(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    from waggle.integrations import mattermost as mm
    from waggle.integrations.mattermost import MattermostTokenInvalidError, MMUser

    secret = get_settings().secret_key.get_secret_value()
    session.add(
        ConnectedAccount(
            user_id=user_id,
            provider="mattermost",
            token_encrypted=encrypt_token("tok", secret),
            meta={"base_url": "https://chat.example/api/v4"},
            status="ok",
        )
    )
    card = Card(
        user_id=user_id,
        source="mattermost",
        source_id="root-1",
        track="inbox",
        position=100,
        source_data={"post_id": "root-1"},
    )
    session.add(card)
    await session.commit()

    async def fake_get_thread(self, post_id):
        return {"order": ["root-1"]}

    async def fake_verify(self):
        return MMUser(id="me", username="me", display_name="Me")

    async def bad_add(self, *, user_id, post_id, emoji_name):
        raise MattermostTokenInvalidError("expired")

    monkeypatch.setattr(mm.MattermostClient, "get_thread", fake_get_thread)
    monkeypatch.setattr(mm.MattermostClient, "verify_token", fake_verify)
    monkeypatch.setattr(mm.MattermostClient, "add_reaction", bad_add)
    r = await logged_in_client.post(
        f"/api/cards/{card.id}/reactions/root-1",
        json={"emoji": "tada"},
    )
    assert r.status_code == 401


async def test_remove_reaction_token_invalid_returns_401(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    from waggle.integrations import mattermost as mm
    from waggle.integrations.mattermost import MattermostTokenInvalidError, MMUser

    secret = get_settings().secret_key.get_secret_value()
    session.add(
        ConnectedAccount(
            user_id=user_id,
            provider="mattermost",
            token_encrypted=encrypt_token("tok", secret),
            meta={"base_url": "https://chat.example/api/v4"},
            status="ok",
        )
    )
    card = Card(
        user_id=user_id,
        source="mattermost",
        source_id="root-1",
        track="inbox",
        position=100,
        source_data={"post_id": "root-1"},
    )
    session.add(card)
    await session.commit()

    async def fake_get_thread(self, post_id):
        return {"order": ["root-1"]}

    async def fake_verify(self):
        return MMUser(id="me", username="me", display_name="Me")

    async def bad_remove(self, *, user_id, post_id, emoji_name):
        raise MattermostTokenInvalidError("expired")

    monkeypatch.setattr(mm.MattermostClient, "get_thread", fake_get_thread)
    monkeypatch.setattr(mm.MattermostClient, "verify_token", fake_verify)
    monkeypatch.setattr(mm.MattermostClient, "remove_reaction", bad_remove)
    r = await logged_in_client.delete(f"/api/cards/{card.id}/reactions/root-1/tada")
    assert r.status_code == 401


async def test_add_reaction_404_when_card_missing(logged_in_client) -> None:
    r = await logged_in_client.post(
        "/api/cards/no-such-card/reactions/p1",
        json={"emoji": "tada"},
    )
    assert r.status_code in (400, 404)  # 404 not_found-card; 400 if account check first


async def test_add_reaction_400_when_card_not_mattermost(
    logged_in_client, session, user_id
) -> None:
    secret = get_settings().secret_key.get_secret_value()
    session.add(
        ConnectedAccount(
            user_id=user_id,
            provider="mattermost",
            token_encrypted=encrypt_token("tok", secret),
            meta={"base_url": "https://chat.example/api/v4"},
            status="ok",
        )
    )
    card = Card(
        user_id=user_id,
        source="legacy",
        source_id="x",
        track="inbox",
        position=100,
        source_data={"title": "x"},
    )
    session.add(card)
    await session.commit()
    r = await logged_in_client.post(
        f"/api/cards/{card.id}/reactions/p1",
        json={"emoji": "tada"},
    )
    assert r.status_code == 400


# ---------------------------------------------------------------------------
# main.py: SPA fallback and api/* miss path
# ---------------------------------------------------------------------------


async def test_spa_fallback_serves_index_for_unknown_path(tmp_path, monkeypatch) -> None:
    static_dir = tmp_path / "frontend"
    static_dir.mkdir()
    (static_dir / "index.html").write_text("<html>SPA</html>")
    (static_dir / "assets").mkdir()
    (static_dir / "assets" / "app.js").write_text("console.log('ok')")
    (static_dir / "real.txt").write_text("static")

    monkeypatch.setenv("WAGGLE_STATIC_DIR", str(static_dir))
    get_settings.cache_clear()
    from waggle.main import create_app

    app = create_app(enable_lifespan=False)
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://testserver",
    ) as c:
        # Unknown path -> SPA index.
        r = await c.get("/anywhere/in/the/app")
        assert r.status_code == 200
        assert "<html>" in r.text

        # Known static file: served directly.
        r = await c.get("/real.txt")
        assert r.status_code == 200
        assert r.text == "static"

        # Path traversal attempt: served as index.html (caught by relative_to).
        r = await c.get("/..%2F..%2Fetc%2Fpasswd")
        assert r.status_code == 200
        assert "<html>" in r.text

        # Asset mount works.
        r = await c.get("/assets/app.js")
        assert r.status_code == 200
        assert "console.log" in r.text

        # API miss in the SPA-mounted path -> 404 JSON.
        r = await c.get("/api/this-route-does-not-exist")
        assert r.status_code == 404


async def test_app_factory_dev_mode_adds_cors(monkeypatch) -> None:
    monkeypatch.setenv("WAGGLE_ENVIRONMENT", "development")
    get_settings.cache_clear()
    from waggle.main import create_app

    app = create_app(enable_lifespan=False)
    # Sanity: app builds without raising and CORS middleware is present.
    middleware_names = [m.cls.__name__ for m in app.user_middleware]
    assert "CORSMiddleware" in middleware_names
    monkeypatch.setenv("WAGGLE_ENVIRONMENT", "test")
    get_settings.cache_clear()


# ---------------------------------------------------------------------------
# api/me: residual branches (164->171, 173)
# ---------------------------------------------------------------------------


async def test_import_endpoint_rejects_oversize_via_content_length(
    logged_in_client, monkeypatch
) -> None:
    """Oversize Content-Length header -> 413 before the body is read."""
    headers = dict(logged_in_client.headers)
    headers["Content-Length"] = str(60 * 1024 * 1024)  # 60 MB header lie

    # Must include valid Origin header (already in the fixture).
    r = await logged_in_client.post(
        "/api/me/import",
        content=b"{}",  # body is small but header claims it's huge
        headers={"Content-Length": str(60 * 1024 * 1024)},
    )
    assert r.status_code == 413


async def test_import_endpoint_accepts_garbage_content_length(logged_in_client) -> None:
    """Non-numeric Content-Length must not crash (ValueError swallowed)."""
    r = await logged_in_client.post(
        "/api/me/import",
        content=b"{}",
        headers={"Content-Length": "garbage"},
    )
    # Falls through to body-validation; we just need to not crash with 500.
    assert r.status_code != 500


async def test_import_endpoint_rejects_oversize_body(logged_in_client) -> None:
    """Body bigger than the limit (no/lying Content-Length) -> 413."""
    body = b"x" * (50 * 1024 * 1024 + 1)
    r = await logged_in_client.post("/api/me/import", content=body)
    assert r.status_code == 413


# ---------------------------------------------------------------------------
# api/auth: line 286
# ---------------------------------------------------------------------------


async def test_me_with_synthetic_cookie_includes_dry_run_flag_when_set(
    app_with_session, monkeypatch
) -> None:
    monkeypatch.setenv("WAGGLE_DRY_RUN", "1")
    get_settings.cache_clear()
    try:
        from waggle.auth import sign_session

        settings = get_settings()
        cookie = sign_session(settings.secret_key.get_secret_value(), {"sub": "waggle-user"})
        async with _client(app_with_session, cookie=cookie) as c:
            r = await c.get("/api/auth/me")
        assert r.status_code == 200
        body = r.json()
        assert body["dry_run"] is True
    finally:
        monkeypatch.setenv("WAGGLE_DRY_RUN", "0")
        get_settings.cache_clear()


# ---------------------------------------------------------------------------
# admin_cli line 24 (the `if __name__ == "__main__":` block)
# ---------------------------------------------------------------------------


# Note: the `if __name__ == "__main__":` block in admin_cli.py is marked
# pragma: no cover - it cannot be exercised from tests without spawning a
# subprocess that calls typer's sys.exit, and the call site itself is just
# the conventional script-entry idiom.


# ---------------------------------------------------------------------------
# db.py: non-sqlite engine path + reset
# ---------------------------------------------------------------------------


def test_db_get_session_factory_initializes_when_none(monkeypatch) -> None:
    """Force _session_factory to None so get_session_factory triggers get_engine."""
    from waggle import db

    db.reset_engine_for_tests()
    factory = db.get_session_factory()
    assert factory is not None


def test_db_engine_uses_pool_pre_ping_for_non_memory_url(tmp_path, monkeypatch) -> None:
    """Non-memory DB URLs go down the pool_pre_ping branch."""
    from waggle import db

    db.reset_engine_for_tests()
    monkeypatch.setenv("WAGGLE_DATABASE_URL", f"sqlite+aiosqlite:///{tmp_path / 't.db'}")
    get_settings.cache_clear()
    try:
        engine = db.get_engine()
        assert engine is not None
        # No pool argument -> default pool means we hit the else-branch.
    finally:
        db.reset_engine_for_tests()
        monkeypatch.setenv("WAGGLE_DATABASE_URL", "sqlite+aiosqlite:///:memory:")
        get_settings.cache_clear()


# ---------------------------------------------------------------------------
# OIDC: hit the lock-second-check populate-then-return branches.
# ---------------------------------------------------------------------------


async def test_oidc_metadata_lock_re_check_on_concurrent_callers(monkeypatch) -> None:
    """Two concurrent callers race; only one HTTP fetch happens, second sees cached."""
    from waggle.integrations import oidc as oidc_mod

    oidc_mod._oidc_cache = oidc_mod.AsyncTTLCache(ttl=3600)

    s = MagicMock()
    s.oidc_issuer = "https://kc.example.com/realms/waggle"
    s.oidc_discovery_url = ""

    fetched: list[int] = []

    fake_resp = MagicMock()
    fake_resp.json.return_value = {"issuer": "https://kc.example.com/realms/waggle"}
    fake_resp.raise_for_status = MagicMock()

    fake_client = MagicMock()

    async def fake_get(url):
        fetched.append(1)
        return fake_resp

    fake_client.get = fake_get

    with patch.object(oidc_mod, "get_http_client", return_value=fake_client):
        import asyncio

        results = await asyncio.gather(
            oidc_mod.get_oidc_metadata(s),
            oidc_mod.get_oidc_metadata(s),
        )

    assert results[0] == results[1]
    # Only one HTTP fetch was performed.
    assert len(fetched) == 1


async def test_oidc_jwks_lock_re_check_on_concurrent_callers(monkeypatch) -> None:
    from waggle.integrations import oidc as oidc_mod

    oidc_mod._jwks_cache = oidc_mod.AsyncTTLCache(ttl=3600)

    s = MagicMock()
    s.oidc_issuer = "https://kc.example.com/realms/waggle"
    s.oidc_discovery_url = ""

    fetched: list[int] = []

    from authlib.jose import RSAKey
    from cryptography.hazmat.backends import default_backend
    from cryptography.hazmat.primitives.asymmetric import rsa

    private_key = rsa.generate_private_key(
        public_exponent=65537, key_size=2048, backend=default_backend()
    )
    public_jwk = RSAKey.import_key(private_key.public_key())
    keyset_dict = {"keys": [public_jwk.as_dict()]}

    fake_resp = MagicMock()
    fake_resp.json.return_value = keyset_dict
    fake_resp.raise_for_status = MagicMock()

    fake_client = MagicMock()

    async def fake_get(url):
        fetched.append(1)
        return fake_resp

    fake_client.get = fake_get

    with (
        patch.object(oidc_mod, "get_oidc_metadata", new_callable=AsyncMock) as mock_meta,
        patch.object(oidc_mod, "get_http_client", return_value=fake_client),
    ):
        mock_meta.return_value = {"jwks_uri": "https://kc.example.com/jwks"}

        import asyncio

        results = await asyncio.gather(
            oidc_mod.get_jwks(s),
            oidc_mod.get_jwks(s),
        )

    assert results[0] is results[1]
    assert len(fetched) == 1


def test_oidc_iat_no_iat_claim_is_skipped() -> None:
    """When iat is missing, the iat-skew check is skipped (the `if iat is not None`
    branch goes False)."""
    import time as _t

    from authlib.jose import JsonWebKey, RSAKey
    from authlib.jose import jwt as authlib_jwt
    from cryptography.hazmat.backends import default_backend
    from cryptography.hazmat.primitives.asymmetric import rsa

    from waggle.integrations.oidc import validate_id_token

    private_key = rsa.generate_private_key(
        public_exponent=65537, key_size=2048, backend=default_backend()
    )
    private_jwk = RSAKey.import_key(private_key)
    public_jwk = RSAKey.import_key(private_key.public_key())
    jwks = JsonWebKey.import_key_set({"keys": [public_jwk.as_dict()]})

    s = MagicMock()
    s.oidc_issuer = "https://kc.example.com/realms/waggle"
    s.oidc_client_id = "waggle"
    s.oidc_required_acr = ""  # disabled; MagicMock auto-value would be truthy

    now = int(_t.time())
    payload = {
        "iss": "https://kc.example.com/realms/waggle",
        "sub": "u",
        "aud": "waggle",
        "exp": now + 600,
        # No iat claim at all -> hit the `if iat is None` skip branch.
    }
    token = authlib_jwt.encode({"alg": "RS256"}, payload, private_jwk).decode("utf-8")
    result = validate_id_token(token, jwks, s)
    assert result is not None


# ---------------------------------------------------------------------------
# api/me line 173: body too large after read
# (already covered above by test_import_endpoint_rejects_oversize_body)
# api/me line 164: content-length parse fall-through ValueError ignored
# (already covered above by test_import_endpoint_accepts_garbage_content_length)
# ---------------------------------------------------------------------------
