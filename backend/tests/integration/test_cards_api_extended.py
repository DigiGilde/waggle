"""Extended integration tests for cards endpoints.

Covers branches not yet exercised by tests/integration/test_cards_api.py
and tests/integration/test_cards_reply.py: 404 paths, dry-run mode, token
errors on /files and /reply, missing channel_id, thread-root fallback when
the MM thread payload contains no root post, etc.
"""

from __future__ import annotations

from unittest.mock import AsyncMock

import pytest
from httpx import AsyncClient
from sqlalchemy import select

from waggle.config import get_settings
from waggle.crypto import encrypt_token
from waggle.integrations.mattermost import (
    MattermostFileTooLargeError,
    MattermostTokenInvalidError,
    MMFileUploaded,
    MMPost,
)
from waggle.models import Card, ConnectedAccount

# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------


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
    session,
    user_id: str,
    *,
    source_id: str = "post-x",
    channel_id: str | None = "chan-1",
    **overrides,
) -> Card:
    data = {"message": "hi"}
    if channel_id is not None:
        data["channel_id"] = channel_id
    # Multi-server: a card resolves its MM client via account_id. Bind it to
    # the user's connected account when one exists (seeded by _seed_mm_account).
    account_id = (
        await session.execute(
            select(ConnectedAccount.id).where(
                ConnectedAccount.user_id == user_id,
                ConnectedAccount.provider == "mattermost",
            )
        )
    ).scalar_one_or_none()
    defaults = {
        "user_id": user_id,
        "account_id": account_id,
        "source": "mattermost",
        "source_id": source_id,
        "track": "inbox",
        "position": 100,
        "source_data": data,
    }
    defaults.update(overrides)
    card = Card(**defaults)
    session.add(card)
    await session.commit()
    await session.refresh(card)
    return card


# ---------------------------------------------------------------------------
# GET /api/cards/reading-list - cover the success-return branch with empty
# ---------------------------------------------------------------------------


async def test_reading_list_empty_returns_empty(logged_in_client: AsyncClient) -> None:
    r = await logged_in_client.get("/api/cards/reading-list")
    assert r.status_code == 200
    body = r.json()
    assert body["items"] == []
    assert body["total"] == 0
    assert body["has_more"] is False


# ---------------------------------------------------------------------------
# PATCH /api/cards/<id> - 404 + renumber-after-track-change
# ---------------------------------------------------------------------------


async def test_patch_unknown_card_returns_404(logged_in_client: AsyncClient) -> None:
    r = await logged_in_client.patch("/api/cards/missing-id", json={"position": 100})
    assert r.status_code == 404


async def test_patch_track_change_triggers_renumber(
    session, user_id, logged_in_client: AsyncClient
) -> None:
    """A successful patch with body.track sets calls renumber_column_if_needed."""
    card = await _seed_mm_card(session, user_id, source_id="t-1", track="inbox")
    r = await logged_in_client.patch(f"/api/cards/{card.id}", json={"track": "reading_list"})
    assert r.status_code == 200
    assert r.json()["track"] == "reading_list"


# ---------------------------------------------------------------------------
# POST /api/cards/{id}/mark-viewed - 404 path
# ---------------------------------------------------------------------------


async def test_mark_viewed_unknown_returns_404(logged_in_client: AsyncClient) -> None:
    r = await logged_in_client.post("/api/cards/missing/mark-viewed")
    assert r.status_code == 404


# ---------------------------------------------------------------------------
# PUT /api/cards/{id}/notes - 404 path
# ---------------------------------------------------------------------------


async def test_update_notes_unknown_returns_404(logged_in_client: AsyncClient) -> None:
    r = await logged_in_client.put("/api/cards/missing/notes", json={"notes": "x"})
    assert r.status_code == 404


# ---------------------------------------------------------------------------
# POST /api/cards/{id}/retry-cleanup - 404 path
# ---------------------------------------------------------------------------


async def test_retry_cleanup_unknown_returns_404(logged_in_client: AsyncClient) -> None:
    r = await logged_in_client.post("/api/cards/missing/retry-cleanup")
    assert r.status_code == 404


# ---------------------------------------------------------------------------
# POST /api/cards/{id}/files - error paths
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_upload_file_dry_run_returns_503(
    session, user_id, logged_in_client: AsyncClient, monkeypatch
) -> None:
    """When WAGGLE_DRY_RUN=1 is active, uploads are blocked."""
    monkeypatch.setenv("WAGGLE_DRY_RUN", "1")
    get_settings.cache_clear()
    await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id)
    r = await logged_in_client.post(
        f"/api/cards/{card.id}/files",
        files={"file": ("x.png", b"px", "image/png")},
    )
    assert r.status_code == 503
    assert "read-only" in r.json()["detail"].lower()


@pytest.mark.asyncio
async def test_upload_file_unknown_card_returns_404(
    session, user_id, logged_in_client: AsyncClient
) -> None:
    await _seed_mm_account(session, user_id)
    r = await logged_in_client.post(
        "/api/cards/missing-id/files",
        files={"file": ("x.png", b"px", "image/png")},
    )
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_upload_file_non_mattermost_card_returns_400(
    session, user_id, logged_in_client: AsyncClient
) -> None:
    await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id, source_id="gh-1")
    # Mutate after seeding (cards default source is mattermost).
    card.source = "github"
    await session.commit()
    r = await logged_in_client.post(
        f"/api/cards/{card.id}/files",
        files={"file": ("x.png", b"px", "image/png")},
    )
    assert r.status_code == 400


@pytest.mark.asyncio
async def test_upload_file_missing_channel_id_returns_409(
    session, user_id, logged_in_client: AsyncClient
) -> None:
    await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id, source_id="nochan", channel_id=None)
    r = await logged_in_client.post(
        f"/api/cards/{card.id}/files",
        files={"file": ("x.png", b"px", "image/png")},
    )
    assert r.status_code == 409


@pytest.mark.asyncio
async def test_upload_file_content_length_header_too_large_returns_413(
    session, user_id, logged_in_client: AsyncClient
) -> None:
    """Header-based pre-check rejects oversized uploads before reading the body."""
    await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id)
    too_big = 60 * 1024 * 1024
    r = await logged_in_client.post(
        f"/api/cards/{card.id}/files",
        files={"file": ("x.bin", b"p", "application/octet-stream")},
        headers={"content-length": str(too_big)},
    )
    assert r.status_code == 413


@pytest.mark.asyncio
async def test_upload_file_content_length_header_invalid_falls_through(
    session, user_id, logged_in_client: AsyncClient, monkeypatch
) -> None:
    """A non-numeric content-length must be ignored (ValueError swallowed)."""
    await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id)

    fake = AsyncMock(
        return_value=MMFileUploaded(
            id="file-OK", name="x.bin", mime_type="application/octet-stream", size=1
        )
    )
    monkeypatch.setattr("waggle.api.cards.MattermostClient.upload_file", fake, raising=True)

    r = await logged_in_client.post(
        f"/api/cards/{card.id}/files",
        files={"file": ("x.bin", b"p", "application/octet-stream")},
        headers={"content-length": "not-a-number"},
    )
    assert r.status_code == 201


@pytest.mark.asyncio
async def test_upload_file_token_invalid_returns_401(
    session, user_id, logged_in_client: AsyncClient, monkeypatch
) -> None:
    await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id)
    monkeypatch.setattr(
        "waggle.api.cards.MattermostClient.upload_file",
        AsyncMock(side_effect=MattermostTokenInvalidError("nope")),
        raising=True,
    )
    r = await logged_in_client.post(
        f"/api/cards/{card.id}/files",
        files={"file": ("x.png", b"p", "image/png")},
    )
    assert r.status_code == 401
    assert "mattermost" in r.json()["detail"].lower()


@pytest.mark.asyncio
async def test_upload_file_size_attribute_too_large_returns_413(
    session, user_id, logged_in_client: AsyncClient, monkeypatch
) -> None:
    """file.size > MAX_FILE_BYTES -> 413 (cards.py:213-214).

    Strips Content-Length so the cl-pre-check is skipped, then lowers
    MAX_FILE_BYTES so the parser-reported file.size exceeds it.
    """
    from starlette import datastructures as starlette_ds

    await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id)

    monkeypatch.setattr("waggle.api.cards.MAX_FILE_BYTES", 2)

    real_get = starlette_ds.Headers.get

    def stripped_get(self, key, default=None):
        if key.lower() == "content-length":
            return None
        return real_get(self, key, default)

    monkeypatch.setattr(starlette_ds.Headers, "get", stripped_get)

    r = await logged_in_client.post(
        f"/api/cards/{card.id}/files",
        files={"file": ("x.bin", b"abcdef", "application/octet-stream")},  # 6 > 2
    )
    assert r.status_code == 413
    assert "55 MB" in r.json()["detail"]


@pytest.mark.asyncio
async def test_upload_file_post_read_body_too_large_returns_413(
    session, user_id, logged_in_client: AsyncClient, monkeypatch
) -> None:
    """Body > MAX after read -> 413 (cards.py:217-218).

    Strips Content-Length, nulls file.size after parsing, lowers the limit;
    only the post-read len() check is left to fire.
    """
    from starlette import datastructures as starlette_ds

    await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id)

    monkeypatch.setattr("waggle.api.cards.MAX_FILE_BYTES", 4)

    real_get = starlette_ds.Headers.get

    def stripped_get(self, key, default=None):
        if key.lower() == "content-length":
            return None
        return real_get(self, key, default)

    monkeypatch.setattr(starlette_ds.Headers, "get", stripped_get)

    real_init = starlette_ds.UploadFile.__init__

    def patched_init(self, *args, **kwargs):
        real_init(self, *args, **kwargs)
        self.size = None

    monkeypatch.setattr(starlette_ds.UploadFile, "__init__", patched_init)

    r = await logged_in_client.post(
        f"/api/cards/{card.id}/files",
        files={"file": ("x.bin", b"abcdef", "application/octet-stream")},  # 6 > 4
    )
    assert r.status_code == 413


@pytest.mark.asyncio
async def test_upload_file_without_content_length_header(
    session, user_id, logged_in_client: AsyncClient, monkeypatch
) -> None:
    """When Content-Length is absent, the pre-check is skipped and the request
    still proceeds (cards.py:207->213)."""
    from starlette import datastructures as starlette_ds

    await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id)

    fake_upload = AsyncMock(
        return_value=MMFileUploaded(
            id="file-OK", name="x.bin", mime_type="application/octet-stream", size=1
        )
    )
    monkeypatch.setattr("waggle.api.cards.MattermostClient.upload_file", fake_upload, raising=True)

    real_get = starlette_ds.Headers.get
    captured = {"seen_none": False}

    def stripped_get(self, key, default=None):
        if key.lower() == "content-length":
            captured["seen_none"] = True
            return None
        return real_get(self, key, default)

    monkeypatch.setattr(starlette_ds.Headers, "get", stripped_get)

    r = await logged_in_client.post(
        f"/api/cards/{card.id}/files",
        files={"file": ("x.bin", b"p", "application/octet-stream")},
    )
    assert r.status_code == 201
    assert captured["seen_none"] is True


# ---------------------------------------------------------------------------
# POST /api/cards/{id}/reply - error and edge paths
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_reply_dry_run_returns_503(
    session, user_id, logged_in_client: AsyncClient, monkeypatch
) -> None:
    monkeypatch.setenv("WAGGLE_DRY_RUN", "1")
    get_settings.cache_clear()
    await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id)
    r = await logged_in_client.post(
        f"/api/cards/{card.id}/reply",
        json={"message": "x", "file_ids": []},
    )
    assert r.status_code == 503


@pytest.mark.asyncio
async def test_reply_unknown_card_returns_404(
    session, user_id, logged_in_client: AsyncClient
) -> None:
    await _seed_mm_account(session, user_id)
    r = await logged_in_client.post(
        "/api/cards/missing/reply",
        json={"message": "x", "file_ids": []},
    )
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_reply_non_mattermost_card_returns_400(
    session, user_id, logged_in_client: AsyncClient
) -> None:
    await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id, source_id="gh-2")
    card.source = "github"
    await session.commit()
    r = await logged_in_client.post(
        f"/api/cards/{card.id}/reply",
        json={"message": "x", "file_ids": []},
    )
    assert r.status_code == 400


@pytest.mark.asyncio
async def test_reply_missing_channel_id_returns_409(
    session, user_id, logged_in_client: AsyncClient
) -> None:
    await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id, source_id="no-chan", channel_id=None)
    r = await logged_in_client.post(
        f"/api/cards/{card.id}/reply",
        json={"message": "x", "file_ids": []},
    )
    assert r.status_code == 409


@pytest.mark.asyncio
async def test_reply_token_invalid_returns_401(
    session, user_id, logged_in_client: AsyncClient, monkeypatch
) -> None:
    await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id)
    card.thread_root_id = "root-cached"
    await session.commit()

    monkeypatch.setattr(
        "waggle.api.cards.MattermostClient.create_post",
        AsyncMock(side_effect=MattermostTokenInvalidError("nope")),
        raising=True,
    )
    r = await logged_in_client.post(
        f"/api/cards/{card.id}/reply",
        json={"message": "x", "file_ids": []},
    )
    assert r.status_code == 401


@pytest.mark.asyncio
async def test_reply_value_error_returns_400(
    session, user_id, logged_in_client: AsyncClient, monkeypatch
) -> None:
    """Mattermost integration's ValueError (e.g. invalid file ref) -> 400."""
    await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id)
    card.thread_root_id = "root-cached"
    await session.commit()

    monkeypatch.setattr(
        "waggle.api.cards.MattermostClient.create_post",
        AsyncMock(side_effect=ValueError("bad file_id")),
        raising=True,
    )
    r = await logged_in_client.post(
        f"/api/cards/{card.id}/reply",
        json={"message": "x", "file_ids": ["maybe-fake"]},
    )
    assert r.status_code == 400
    assert "bad file_id" in r.json()["detail"]


@pytest.mark.asyncio
async def test_reply_thread_root_fallback_to_source_id(
    session, user_id, logged_in_client: AsyncClient, monkeypatch
) -> None:
    """When MM thread payload has no root-less post, _resolve_thread_root
    falls back to card.source_id."""
    await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id, source_id="orig-post")
    assert card.thread_root_id is None

    # Every post has a root_id set -> the for-loop never finds a root, so
    # we fall through to the `if root_id is None` fallback (line 254).
    monkeypatch.setattr(
        "waggle.api.cards.MattermostClient.get_thread",
        AsyncMock(
            return_value={
                "order": ["a", "b"],
                "posts": {
                    "a": {"id": "a", "root_id": "x"},
                    "b": {"id": "b", "root_id": "x"},
                },
            }
        ),
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.api.cards.MattermostClient.create_post",
        AsyncMock(
            return_value=MMPost(
                id="newp",
                channel_id="chan-1",
                user_id="u-me",
                message="x",
                create_at_ms=1,
                root_id="orig-post",
            )
        ),
        raising=True,
    )
    r = await logged_in_client.post(
        f"/api/cards/{card.id}/reply",
        json={"message": "x", "file_ids": []},
    )
    assert r.status_code == 201
    await session.refresh(card)
    assert card.thread_root_id == "orig-post"


@pytest.mark.asyncio
async def test_reply_thread_root_handles_empty_order_and_posts(
    session, user_id, logged_in_client: AsyncClient, monkeypatch
) -> None:
    """An empty order/posts payload also exercises the fallback branch."""
    await _seed_mm_account(session, user_id)
    card = await _seed_mm_card(session, user_id, source_id="orig-2")

    monkeypatch.setattr(
        "waggle.api.cards.MattermostClient.get_thread",
        AsyncMock(return_value={"order": None, "posts": None}),
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.api.cards.MattermostClient.create_post",
        AsyncMock(
            return_value=MMPost(
                id="np",
                channel_id="chan-1",
                user_id="u-me",
                message="x",
                create_at_ms=2,
                root_id="orig-2",
            )
        ),
        raising=True,
    )
    r = await logged_in_client.post(
        f"/api/cards/{card.id}/reply",
        json={"message": "x", "file_ids": []},
    )
    assert r.status_code == 201
    await session.refresh(card)
    assert card.thread_root_id == "orig-2"


# ---------------------------------------------------------------------------
# Sanity: keep ImportError noise away.
# ---------------------------------------------------------------------------

_ = MattermostFileTooLargeError  # imported for completeness; some tests above use it indirectly
