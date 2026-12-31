"""Integration tests for the outgoing-posts API - extended error/edge paths.

Drives the missing branches in waggle/api/outgoing_posts.py:
- _ensure_card 404
- draft GET 404
- draft PUT FileRefMissingError -> 400
- create-scheduled with abort_on_thread_change snapshot paths (no-account,
  account-no-base-url, account-not-ok, MattermostTokenInvalidError, generic
  exception in get_thread)
- create-scheduled FileRefMissingError -> 400
- _snapshot_thread_baseline no root / empty root post
- list_scheduled_posts top-level (no card scope)
- list_scheduled_for_card empty result
- cancel/patch/send-now error mapping (404/410/400)
- wipe_done happy path
- delete_outgoing_file path-traversal -> 400
"""

from __future__ import annotations

import errno
import uuid
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select

from waggle.auth import sign_session
from waggle.config import get_settings
from waggle.crypto import encrypt_token
from waggle.integrations import mattermost as mm_module
from waggle.integrations.mattermost import MattermostTokenInvalidError
from waggle.models import Card, ConnectedAccount, OutgoingPost, User
from waggle.models.outgoing_post import OutgoingState
from waggle.services import outgoing_files


@pytest.fixture(autouse=True)
def isolated_data_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("WAGGLE_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("WAGGLE_ALLOWED_ORIGINS", "http://localhost:5173")
    get_settings.cache_clear()
    return tmp_path


async def _account_id_for(session, user_id: str) -> str | None:
    """Return the user's connected MM account id (multi-server card binding)."""
    return (
        await session.execute(
            select(ConnectedAccount.id).where(
                ConnectedAccount.user_id == user_id,
                ConnectedAccount.provider == "mattermost",
            )
        )
    ).scalar_one_or_none()


async def _seed_card(session, user_id: str, sid: str = "p-ext") -> Card:
    c = Card(
        user_id=user_id,
        account_id=await _account_id_for(session, user_id),
        source="mattermost",
        source_id=sid,
        track="todo",
        position=10,
        source_data={"channel_id": "c1"},
    )
    session.add(c)
    await session.commit()
    await session.refresh(c)
    return c


def _future_iso(seconds: int = 3600) -> str:
    return (datetime.now(UTC) + timedelta(seconds=seconds)).isoformat()


# --- _ensure_card 404 -------------------------------------------------------


@pytest.mark.asyncio
async def test_get_draft_404_for_unknown_card(logged_in_client: AsyncClient) -> None:
    r = await logged_in_client.get(f"/api/cards/{uuid.uuid4()}/draft")
    assert r.status_code == 404
    assert r.json()["detail"] == "Deze kaart is niet gevonden."


@pytest.mark.asyncio
async def test_delete_draft_404_for_unknown_card(logged_in_client: AsyncClient) -> None:
    r = await logged_in_client.delete(f"/api/cards/{uuid.uuid4()}/draft")
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_create_scheduled_404_for_unknown_card(logged_in_client: AsyncClient) -> None:
    body = {
        "content": "x",
        "scheduled_at": _future_iso(),
        "abort_on_thread_change": False,
        "file_refs": [],
    }
    r = await logged_in_client.post(f"/api/cards/{uuid.uuid4()}/scheduled-posts", json=body)
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_list_scheduled_for_unknown_card_404(logged_in_client: AsyncClient) -> None:
    r = await logged_in_client.get(f"/api/cards/{uuid.uuid4()}/scheduled-posts")
    assert r.status_code == 404


# --- draft endpoints --------------------------------------------------------


@pytest.mark.asyncio
async def test_draft_put_with_unknown_file_ref_returns_400(
    logged_in_client: AsyncClient, session, user_id
) -> None:
    card = await _seed_card(session, user_id)
    r = await logged_in_client.put(
        f"/api/cards/{card.id}/draft",
        json={"content": "hi", "file_refs": ["bogusref"]},
    )
    assert r.status_code == 400
    assert "Deze bijlage is niet gevonden" in r.json()["detail"]


@pytest.mark.asyncio
async def test_draft_get_returns_when_present(
    logged_in_client: AsyncClient, session, user_id
) -> None:
    card = await _seed_card(session, user_id)
    await logged_in_client.put(f"/api/cards/{card.id}/draft", json={"content": "ping"})
    r = await logged_in_client.get(f"/api/cards/{card.id}/draft")
    assert r.status_code == 200
    body = r.json()
    assert body["card_id"] == str(card.id)
    assert body["content"] == "ping"


@pytest.mark.asyncio
async def test_draft_get_returns_200_null_when_card_has_no_draft(
    logged_in_client: AsyncClient, session, user_id
) -> None:
    """Card exists and user owns it but no draft yet: 200 + null body.

    Prevents the browser-console-noise from the old 404 behaviour where
    every card-open without a draft logged a 'Failed to load resource'.
    """
    card = await _seed_card(session, user_id)
    r = await logged_in_client.get(f"/api/cards/{card.id}/draft")
    assert r.status_code == 200
    assert r.json() is None


# --- create_scheduled abort_on_thread_change paths --------------------------


@pytest.mark.asyncio
async def test_create_scheduled_abort_no_mm_account_still_succeeds(
    logged_in_client: AsyncClient, session, user_id
) -> None:
    """No MM account connected -> _maybe_build_mm_client returns None;
    schedule still succeeds with thread_baseline=None."""
    card = await _seed_card(session, user_id)
    r = await logged_in_client.post(
        f"/api/cards/{card.id}/scheduled-posts",
        json={
            "content": "x",
            "scheduled_at": _future_iso(3600),
            "abort_on_thread_change": True,
            "file_refs": [],
        },
    )
    assert r.status_code == 201
    op_id = r.json()["id"]
    op = await session.get(OutgoingPost, op_id)
    await session.refresh(op)
    assert op.thread_baseline is None


@pytest.mark.asyncio
async def test_create_scheduled_abort_mm_account_not_ok_returns_none(
    logged_in_client: AsyncClient, session, user_id
) -> None:
    """ConnectedAccount with status != 'ok' -> _maybe_build_mm_client returns None."""
    secret = get_settings().secret_key.get_secret_value()
    session.add(
        ConnectedAccount(
            user_id=user_id,
            provider="mattermost",
            base_url="https://mm.example/api/v4",
            token_encrypted=encrypt_token("t", secret),
            status="error",
            meta={"user_id": "u1"},
        )
    )
    await session.flush()
    card = await _seed_card(session, user_id)
    await session.commit()

    r = await logged_in_client.post(
        f"/api/cards/{card.id}/scheduled-posts",
        json={
            "content": "x",
            "scheduled_at": _future_iso(3600),
            "abort_on_thread_change": True,
            "file_refs": [],
        },
    )
    assert r.status_code == 201
    op_id = r.json()["id"]
    op = await session.get(OutgoingPost, op_id)
    await session.refresh(op)
    assert op.thread_baseline is None


@pytest.mark.asyncio
async def test_create_scheduled_abort_mm_account_no_base_url(
    logged_in_client: AsyncClient, session, user_id
) -> None:
    """ConnectedAccount with an empty base_url -> _maybe_build_mm_client returns None."""
    secret = get_settings().secret_key.get_secret_value()
    session.add(
        ConnectedAccount(
            user_id=user_id,
            provider="mattermost",
            base_url="",  # empty -> `not account.base_url` short-circuits to None
            token_encrypted=encrypt_token("t", secret),
            status="ok",
            meta={"user_id": "u1"},
        )
    )
    await session.flush()
    card = await _seed_card(session, user_id)
    await session.commit()

    r = await logged_in_client.post(
        f"/api/cards/{card.id}/scheduled-posts",
        json={
            "content": "y",
            "scheduled_at": _future_iso(3600),
            "abort_on_thread_change": True,
            "file_refs": [],
        },
    )
    assert r.status_code == 201
    op_id = r.json()["id"]
    op = await session.get(OutgoingPost, op_id)
    await session.refresh(op)
    assert op.thread_baseline is None


@pytest.mark.asyncio
async def test_create_scheduled_abort_token_invalid_swallowed(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
) -> None:
    """MattermostTokenInvalidError during snapshot is non-fatal."""
    secret = get_settings().secret_key.get_secret_value()
    session.add(
        ConnectedAccount(
            user_id=user_id,
            provider="mattermost",
            base_url="https://mm.example/api/v4",
            token_encrypted=encrypt_token("t", secret),
            status="ok",
            meta={"user_id": "u1"},
        )
    )
    await session.flush()
    card = await _seed_card(session, user_id)
    card.thread_root_id = "root-x"
    await session.commit()

    async def _raise(*a, **kw):
        raise MattermostTokenInvalidError("expired")

    monkeypatch.setattr(mm_module.MattermostClient, "get_thread", _raise)

    r = await logged_in_client.post(
        f"/api/cards/{card.id}/scheduled-posts",
        json={
            "content": "z",
            "scheduled_at": _future_iso(3600),
            "abort_on_thread_change": True,
            "file_refs": [],
        },
    )
    assert r.status_code == 201
    op_id = r.json()["id"]
    op = await session.get(OutgoingPost, op_id)
    await session.refresh(op)
    assert op.thread_baseline is None


@pytest.mark.asyncio
async def test_create_scheduled_abort_generic_exception_swallowed(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
) -> None:
    """A non-token error during snapshot is also swallowed (best-effort)."""
    secret = get_settings().secret_key.get_secret_value()
    session.add(
        ConnectedAccount(
            user_id=user_id,
            provider="mattermost",
            base_url="https://mm.example/api/v4",
            token_encrypted=encrypt_token("t", secret),
            status="ok",
            meta={"user_id": "u1"},
        )
    )
    await session.flush()
    card = await _seed_card(session, user_id)
    card.thread_root_id = "root-x"
    await session.commit()

    async def _raise(*a, **kw):
        raise RuntimeError("upstream timeout")

    monkeypatch.setattr(mm_module.MattermostClient, "get_thread", _raise)

    r = await logged_in_client.post(
        f"/api/cards/{card.id}/scheduled-posts",
        json={
            "content": "z",
            "scheduled_at": _future_iso(3600),
            "abort_on_thread_change": True,
            "file_refs": [],
        },
    )
    assert r.status_code == 201


@pytest.mark.asyncio
async def test_create_scheduled_abort_no_root_id_no_baseline(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
) -> None:
    """Card without thread_root_id, source_id, or source_data thread_root_id ->
    snapshot returns None (line 221)."""
    secret = get_settings().secret_key.get_secret_value()
    account = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url="https://mm.example/api/v4",
        token_encrypted=encrypt_token("t", secret),
        status="ok",
        meta={"user_id": "u1"},
    )
    session.add(account)
    await session.flush()
    # Card with empty source_id and no thread_root_id.
    c = Card(
        user_id=user_id,
        account_id=account.id,
        source="mattermost",
        source_id="",
        track="todo",
        position=10,
        source_data={},
    )
    session.add(c)
    await session.commit()
    await session.refresh(c)

    fake_thread = AsyncMock(return_value={"order": [], "posts": {}})
    monkeypatch.setattr(mm_module.MattermostClient, "get_thread", fake_thread)

    r = await logged_in_client.post(
        f"/api/cards/{c.id}/scheduled-posts",
        json={
            "content": "x",
            "scheduled_at": _future_iso(3600),
            "abort_on_thread_change": True,
            "file_refs": [],
        },
    )
    assert r.status_code == 201
    # get_thread must NOT have been called - no root id to snapshot.
    fake_thread.assert_not_called()
    op_id = r.json()["id"]
    op = await session.get(OutgoingPost, op_id)
    await session.refresh(op)
    assert op.thread_baseline is None


@pytest.mark.asyncio
async def test_create_scheduled_abort_empty_root_post_returns_none(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
) -> None:
    """get_thread returns posts dict where root is missing -> snapshot returns None
    (line 227)."""
    secret = get_settings().secret_key.get_secret_value()
    session.add(
        ConnectedAccount(
            user_id=user_id,
            provider="mattermost",
            base_url="https://mm.example/api/v4",
            token_encrypted=encrypt_token("t", secret),
            status="ok",
            meta={"user_id": "u1"},
        )
    )
    await session.flush()
    card = await _seed_card(session, user_id)
    card.thread_root_id = "root-missing"
    await session.commit()

    fake_thread = AsyncMock(return_value={"order": [], "posts": {}})
    monkeypatch.setattr(mm_module.MattermostClient, "get_thread", fake_thread)

    r = await logged_in_client.post(
        f"/api/cards/{card.id}/scheduled-posts",
        json={
            "content": "x",
            "scheduled_at": _future_iso(3600),
            "abort_on_thread_change": True,
            "file_refs": [],
        },
    )
    assert r.status_code == 201
    op_id = r.json()["id"]
    op = await session.get(OutgoingPost, op_id)
    await session.refresh(op)
    assert op.thread_baseline is None


@pytest.mark.asyncio
async def test_create_scheduled_thread_root_from_source_data(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
) -> None:
    """When card has no thread_root_id, fall back to source_data.thread_root_id."""
    secret = get_settings().secret_key.get_secret_value()
    account = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url="https://mm.example/api/v4",
        token_encrypted=encrypt_token("t", secret),
        status="ok",
        meta={"user_id": "u1"},
    )
    session.add(account)
    await session.flush()
    c = Card(
        user_id=user_id,
        account_id=account.id,
        source="mattermost",
        source_id="",
        track="todo",
        position=10,
        source_data={"channel_id": "c1", "thread_root_id": "fallback-root"},
    )
    session.add(c)
    await session.commit()
    await session.refresh(c)

    fake_thread = AsyncMock(
        return_value={
            "order": ["fallback-root"],
            "posts": {
                "fallback-root": {"id": "fallback-root", "root_id": "", "update_at": 9},
            },
        }
    )
    monkeypatch.setattr(mm_module.MattermostClient, "get_thread", fake_thread)

    r = await logged_in_client.post(
        f"/api/cards/{c.id}/scheduled-posts",
        json={
            "content": "x",
            "scheduled_at": _future_iso(3600),
            "abort_on_thread_change": True,
            "file_refs": [],
        },
    )
    assert r.status_code == 201
    op_id = r.json()["id"]
    op = await session.get(OutgoingPost, op_id)
    await session.refresh(op)
    assert op.thread_baseline is not None
    assert op.thread_baseline["root_post_id"] == "fallback-root"


@pytest.mark.asyncio
async def test_create_scheduled_unknown_file_ref_returns_400(
    logged_in_client: AsyncClient, session, user_id
) -> None:
    card = await _seed_card(session, user_id)
    body = {
        "content": "x",
        "scheduled_at": _future_iso(3600),
        "abort_on_thread_change": False,
        "file_refs": ["does-not-exist"],
    }
    r = await logged_in_client.post(f"/api/cards/{card.id}/scheduled-posts", json=body)
    assert r.status_code == 400
    assert "Deze bijlage is niet gevonden" in r.json()["detail"]


# --- list endpoints ---------------------------------------------------------


@pytest.mark.asyncio
async def test_list_scheduled_for_card_empty(
    logged_in_client: AsyncClient, session, user_id
) -> None:
    card = await _seed_card(session, user_id)
    r = await logged_in_client.get(f"/api/cards/{card.id}/scheduled-posts")
    assert r.status_code == 200
    assert r.json() == {"items": []}


@pytest.mark.asyncio
async def test_list_scheduled_top_level_returns_serialized(
    logged_in_client: AsyncClient, session, user_id
) -> None:
    card = await _seed_card(session, user_id)
    r = await logged_in_client.post(
        f"/api/cards/{card.id}/scheduled-posts",
        json={
            "content": "abc",
            "scheduled_at": _future_iso(3600),
            "abort_on_thread_change": False,
            "file_refs": [],
        },
    )
    assert r.status_code == 201

    r = await logged_in_client.get("/api/scheduled-posts")
    assert r.status_code == 200
    items = r.json()["items"]
    assert len(items) == 1
    assert items[0]["content"] == "abc"
    assert items[0]["state"] == OutgoingState.SCHEDULED


@pytest.mark.asyncio
async def test_list_scheduled_invalid_state_filter_422(
    logged_in_client: AsyncClient,
) -> None:
    """state must match one of the known values."""
    r = await logged_in_client.get("/api/scheduled-posts?state=bogus")
    assert r.status_code == 422


# --- cancel / patch / send-now error paths ---------------------------------


@pytest.mark.asyncio
async def test_patch_404_when_unknown(logged_in_client: AsyncClient) -> None:
    r = await logged_in_client.patch(f"/api/scheduled-posts/{uuid.uuid4()}", json={"content": "x"})
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_patch_400_when_scheduled_at_in_past(
    logged_in_client: AsyncClient, session, user_id
) -> None:
    card = await _seed_card(session, user_id)
    r = await logged_in_client.post(
        f"/api/cards/{card.id}/scheduled-posts",
        json={
            "content": "x",
            "scheduled_at": _future_iso(3600),
            "abort_on_thread_change": False,
            "file_refs": [],
        },
    )
    op_id = r.json()["id"]

    r = await logged_in_client.patch(
        f"/api/scheduled-posts/{op_id}",
        json={"scheduled_at": (datetime.now(UTC) - timedelta(seconds=10)).isoformat()},
    )
    assert r.status_code == 400


@pytest.mark.asyncio
async def test_patch_400_when_unknown_file_ref(
    logged_in_client: AsyncClient, session, user_id
) -> None:
    card = await _seed_card(session, user_id)
    r = await logged_in_client.post(
        f"/api/cards/{card.id}/scheduled-posts",
        json={
            "content": "x",
            "scheduled_at": _future_iso(3600),
            "abort_on_thread_change": False,
            "file_refs": [],
        },
    )
    op_id = r.json()["id"]

    r = await logged_in_client.patch(
        f"/api/scheduled-posts/{op_id}",
        json={"file_refs": ["nope"]},
    )
    assert r.status_code == 400


@pytest.mark.asyncio
async def test_patch_410_when_terminal(logged_in_client: AsyncClient, session, user_id) -> None:
    card = await _seed_card(session, user_id)
    op = OutgoingPost(user_id=user_id, card_id=card.id, state=OutgoingState.SENT, content="dead")
    session.add(op)
    await session.commit()
    r = await logged_in_client.patch(f"/api/scheduled-posts/{op.id}", json={"content": "x"})
    assert r.status_code == 410


@pytest.mark.asyncio
async def test_send_now_404_when_unknown(logged_in_client: AsyncClient) -> None:
    r = await logged_in_client.post(f"/api/scheduled-posts/{uuid.uuid4()}/send-now")
    assert r.status_code == 404


# --- cross-user isolation: 404, not 403 (avoid existence leaks) -------------


@pytest.mark.asyncio
async def test_other_users_scheduled_post_appears_404(
    logged_in_client: AsyncClient, session, user_id
) -> None:
    """A scheduled post owned by a different user must appear as 404 (not 403)."""
    from waggle.models import User
    from waggle.models.base import utcnow

    other = User(
        oidc_sub="other-user-sub",
        email="other@example.com",
        terms_accepted_at=utcnow(),
        terms_version=1,
    )
    session.add(other)
    await session.flush()

    other_card = Card(
        user_id=other.id,
        source="mattermost",
        source_id="other-card",
        track="todo",
        position=1,
        source_data={"channel_id": "c"},
    )
    session.add(other_card)
    await session.flush()

    other_op = OutgoingPost(
        user_id=other.id,
        card_id=other_card.id,
        state=OutgoingState.SCHEDULED,
        content="secret",
        scheduled_at=datetime.now(UTC) + timedelta(hours=1),
    )
    session.add(other_op)
    await session.commit()

    # The synthetic-dev user (logged_in_client) must not see other_op exists.
    for verb, url in [
        ("DELETE", f"/api/scheduled-posts/{other_op.id}"),
        ("POST", f"/api/scheduled-posts/{other_op.id}/send-now"),
    ]:
        if verb == "DELETE":
            r = await logged_in_client.delete(url)
        else:
            r = await logged_in_client.post(url)
        assert r.status_code == 404, (verb, url, r.status_code)

    r = await logged_in_client.patch(
        f"/api/scheduled-posts/{other_op.id}", json={"content": "hijack"}
    )
    assert r.status_code == 404


# --- wipe-done served via API -----------------------------------------------


@pytest.mark.asyncio
async def test_wipe_done_with_no_terminal_rows_returns_zero(
    logged_in_client: AsyncClient,
) -> None:
    r = await logged_in_client.post("/api/scheduled-posts/wipe-done")
    assert r.status_code == 200
    assert r.json() == {"deleted": 0}


# --- delete_outgoing_file path-traversal -> 400 ----------------------------


@pytest.mark.asyncio
async def test_delete_outgoing_file_invalid_ref_returns_400(
    logged_in_client: AsyncClient,
) -> None:
    """A ref containing path-traversal triggers ValueError -> 400."""
    # Use a ref string with backslash to trip _ref_dir validation.
    # FastAPI/httpx will URL-encode `..` so we use a safe-to-route invalid char.
    r = await logged_in_client.delete("/api/outgoing-files/has%5Cbackslash")
    assert r.status_code == 400


# --- upload-outgoing-file size guards ---------------------------------------


def _strip_content_length(monkeypatch, seen: dict | None = None) -> None:
    """Make request.headers.get('content-length') return None.

    Lets a test skip the header pre-check and reach the later size guards.
    """
    from starlette import datastructures as starlette_ds

    real_get = starlette_ds.Headers.get

    def stripped_get(self, key, default=None):
        if key.lower() == "content-length":
            if seen is not None:
                seen["none"] = True
            return None
        return real_get(self, key, default)

    monkeypatch.setattr(starlette_ds.Headers, "get", stripped_get)


@pytest.mark.asyncio
async def test_upload_outgoing_cl_header_too_large_returns_413(
    logged_in_client: AsyncClient,
) -> None:
    """Content-Length header above the per-file limit -> 413."""
    too_big = 200 * 1024 * 1024
    r = await logged_in_client.post(
        "/api/outgoing-files",
        files={"file": ("x.bin", b"x", "application/octet-stream")},
        headers={"content-length": str(too_big)},
    )
    assert r.status_code == 413
    assert "groter dan" in r.json()["detail"]


@pytest.mark.asyncio
async def test_upload_outgoing_cl_header_invalid_falls_through(
    logged_in_client: AsyncClient,
) -> None:
    """Non-numeric Content-Length is swallowed (ValueError) and request proceeds."""
    r = await logged_in_client.post(
        "/api/outgoing-files",
        files={"file": ("x.bin", b"x", "application/octet-stream")},
        headers={"content-length": "not-a-number"},
    )
    assert r.status_code == 201


@pytest.mark.asyncio
async def test_upload_outgoing_limit_comes_from_account_meta(
    logged_in_client: AsyncClient, session, user_id
) -> None:
    """The ceiling is the MM server's FileSettings.MaxFileSize, not our fallback."""
    secret = get_settings().secret_key.get_secret_value()
    session.add(
        ConnectedAccount(
            user_id=user_id,
            provider="mattermost",
            base_url="https://mm.example/api/v4",
            token_encrypted=encrypt_token("t", secret),
            status="ok",
            meta={"user_id": "u1", "mm_max_file_size": 5 * 1024 * 1024},
        )
    )
    await session.commit()

    r = await logged_in_client.post(
        "/api/outgoing-files",
        files={"file": ("x.bin", b"x" * 10, "application/octet-stream")},
        headers={"content-length": str(6 * 1024 * 1024)},
    )
    assert r.status_code == 413
    # The server's 5 MB, not the 100 MB fallback.
    assert "5 MB" in r.json()["detail"]


@pytest.mark.asyncio
async def test_upload_outgoing_file_size_too_large_returns_413(
    logged_in_client: AsyncClient, monkeypatch
) -> None:
    """The parser-reported file.size above the limit -> 413.

    Strips Content-Length so the header pre-check is skipped, then lowers the
    fallback limit so the parser-reported file.size exceeds it.
    """
    from waggle.services import outgoing_files

    monkeypatch.setattr(outgoing_files, "DEFAULT_MAX_FILE_BYTES", 2)
    _strip_content_length(monkeypatch)

    r = await logged_in_client.post(
        "/api/outgoing-files",
        files={"file": ("x.bin", b"abcdef", "application/octet-stream")},  # 6 > 2
    )
    assert r.status_code == 413
    assert "groter dan" in r.json()["detail"]


@pytest.mark.asyncio
async def test_upload_outgoing_post_read_body_too_large_returns_413(
    logged_in_client: AsyncClient, monkeypatch
) -> None:
    """Post-read body above the limit -> 413.

    Strips Content-Length, nulls file.size, lowers the limit; only the
    post-read len() check is left to fire.
    """
    from starlette import datastructures as starlette_ds

    from waggle.services import outgoing_files

    monkeypatch.setattr(outgoing_files, "DEFAULT_MAX_FILE_BYTES", 4)
    _strip_content_length(monkeypatch)

    real_init = starlette_ds.UploadFile.__init__

    def patched_init(self, *args, **kwargs):
        real_init(self, *args, **kwargs)
        self.size = None

    monkeypatch.setattr(starlette_ds.UploadFile, "__init__", patched_init)

    r = await logged_in_client.post(
        "/api/outgoing-files",
        files={"file": ("x.bin", b"abcdef", "application/octet-stream")},  # 6 > 4
    )
    assert r.status_code == 413


@pytest.mark.asyncio
async def test_upload_outgoing_without_content_length_header(
    logged_in_client: AsyncClient, monkeypatch
) -> None:
    """When Content-Length is absent the pre-check is skipped."""
    seen: dict = {"none": False}
    _strip_content_length(monkeypatch, seen)

    r = await logged_in_client.post(
        "/api/outgoing-files",
        files={"file": ("x.bin", b"p", "application/octet-stream")},
    )
    assert r.status_code == 201
    assert seen["none"] is True


@pytest.mark.asyncio
async def test_upload_outgoing_store_too_large_returns_413(
    logged_in_client: AsyncClient, monkeypatch
) -> None:
    """outgoing_files.store_upload raises FileTooLargeError -> 413."""
    from waggle.services import outgoing_files

    def boom(**_kw):
        raise outgoing_files.FileTooLargeError(1024)

    monkeypatch.setattr(outgoing_files, "store_upload", boom)
    r = await logged_in_client.post(
        "/api/outgoing-files",
        files={"file": ("x.bin", b"p", "application/octet-stream")},
    )
    assert r.status_code == 413
    assert "groter dan" in r.json()["detail"]


@pytest.mark.asyncio
async def test_upload_outgoing_store_quota_exceeded_returns_413(
    logged_in_client: AsyncClient, session, monkeypatch
) -> None:
    """outgoing_files.store_upload raises QuotaExceededError -> 413, no server numbers."""
    from sqlalchemy import select

    from waggle.models.audit_event import AuditEvent
    from waggle.services import outgoing_files

    def boom(**_kw):
        raise outgoing_files.QuotaExceededError(1024)

    monkeypatch.setattr(outgoing_files, "store_upload", boom)
    r = await logged_in_client.post(
        "/api/outgoing-files",
        files={"file": ("x.bin", b"p", "application/octet-stream")},
    )
    assert r.status_code == 413
    detail = r.json()["detail"]
    assert "te veel bijlagen geparkeerd" in detail
    assert "1024" not in detail

    # The refusal is audited (BIO capacity/abuse signal).
    events = (
        (
            await session.execute(
                select(AuditEvent).where(AuditEvent.event_type == "outgoing_attachment_quota")
            )
        )
        .scalars()
        .all()
    )
    assert len(events) == 1


@pytest.mark.asyncio
async def test_upload_outgoing_store_disk_full_returns_507(
    logged_in_client: AsyncClient, monkeypatch
) -> None:
    """outgoing_files.store_upload raises DiskFullError -> 507, free bytes not leaked."""
    from waggle.services import outgoing_files

    def boom(**_kw):
        raise outgoing_files.DiskFullError("insufficient disk space: 4096 bytes free")

    monkeypatch.setattr(outgoing_files, "store_upload", boom)
    r = await logged_in_client.post(
        "/api/outgoing-files",
        files={"file": ("x.bin", b"p", "application/octet-stream")},
    )
    assert r.status_code == 507
    detail = r.json()["detail"]
    assert "opslagruimte" in detail
    assert "4096" not in detail


# --- auth (no cookie) -------------------------------------------------------


@pytest.mark.asyncio
async def test_endpoints_require_auth(client: AsyncClient, session, user_id) -> None:
    """Without a session cookie, every outgoing-post endpoint returns 401."""
    card = await _seed_card(session, user_id)
    cases = [
        ("GET", f"/api/cards/{card.id}/draft", None),
        ("PUT", f"/api/cards/{card.id}/draft", {"content": "x"}),
        ("DELETE", f"/api/cards/{card.id}/draft", None),
        (
            "POST",
            f"/api/cards/{card.id}/scheduled-posts",
            {
                "content": "x",
                "scheduled_at": _future_iso(3600),
                "abort_on_thread_change": False,
                "file_refs": [],
            },
        ),
        ("GET", "/api/scheduled-posts", None),
        ("GET", f"/api/cards/{card.id}/scheduled-posts", None),
        ("DELETE", "/api/scheduled-posts/anything", None),
        ("PATCH", "/api/scheduled-posts/anything", {"content": "x"}),
        ("POST", "/api/scheduled-posts/anything/send-now", None),
        ("POST", "/api/scheduled-posts/wipe-done", None),
        ("DELETE", "/api/outgoing-files/anyref", None),
    ]
    for method, url, body in cases:
        r = await client.request(method, url, json=body)
        assert r.status_code == 401, f"{method} {url} -> {r.status_code}"


# --- successful patch (covers happy-path fall-through) ----------------------


@pytest.mark.asyncio
async def test_patch_only_sequence(logged_in_client: AsyncClient, session, user_id) -> None:
    card = await _seed_card(session, user_id)
    r = await logged_in_client.post(
        f"/api/cards/{card.id}/scheduled-posts",
        json={
            "content": "x",
            "scheduled_at": _future_iso(3600),
            "abort_on_thread_change": False,
            "file_refs": [],
        },
    )
    op_id = r.json()["id"]
    r = await logged_in_client.patch(f"/api/scheduled-posts/{op_id}", json={"sequence": 3})
    assert r.status_code == 200
    assert r.json()["sequence"] == 3


@pytest.mark.asyncio
async def test_send_now_410_for_terminal_is_noop_returning_200(
    logged_in_client: AsyncClient, session, user_id
) -> None:
    """schedule_now on terminal state is a silent no-op (returns 200)."""
    card = await _seed_card(session, user_id)
    op = OutgoingPost(
        user_id=user_id,
        card_id=card.id,
        state=OutgoingState.FAILED,
        content="dead",
    )
    session.add(op)
    await session.commit()
    r = await logged_in_client.post(f"/api/scheduled-posts/{op.id}/send-now")
    assert r.status_code == 200
    assert r.json()["state"] == OutgoingState.FAILED


@pytest.mark.asyncio
async def test_cancel_scheduled_for_cancelled_is_noop(
    logged_in_client: AsyncClient, session, user_id
) -> None:
    card = await _seed_card(session, user_id)
    op = OutgoingPost(
        user_id=user_id,
        card_id=card.id,
        state=OutgoingState.CANCELLED,
        content="x",
    )
    session.add(op)
    await session.commit()
    r = await logged_in_client.delete(f"/api/scheduled-posts/{op.id}")
    assert r.status_code == 204


@pytest.mark.asyncio
async def test_list_scheduled_for_card_with_include_terminal(
    logged_in_client: AsyncClient, session, user_id
) -> None:
    card = await _seed_card(session, user_id)
    session.add(
        OutgoingPost(
            user_id=user_id,
            card_id=card.id,
            state=OutgoingState.SENT,
            content="done",
        )
    )
    session.add(
        OutgoingPost(
            user_id=user_id,
            card_id=card.id,
            state=OutgoingState.SCHEDULED,
            content="active",
            scheduled_at=datetime.now(UTC) + timedelta(hours=2),
        )
    )
    await session.commit()

    r = await logged_in_client.get(f"/api/cards/{card.id}/scheduled-posts?include_terminal=true")
    assert r.status_code == 200
    items = r.json()["items"]
    assert {i["content"] for i in items} == {"done", "active"}


# ---------- Cross-user IDOR + quota + hard cap, through the real endpoints --
#
# The ownership checks in outgoing_files are unit-tested directly. The actual attack
# is a SECOND logged-in user spending someone else's ref through the API. Removing the
# guards leaves the whole suite green except the unit file, so these tests are what make
# that mutation fail.
#
# logged_in_client and logged_in_oidc_client share one AsyncClient (one cookie jar), so
# they cannot both be "logged in" at once. Build two independent clients instead.


async def _synthetic_user_id(session) -> str:
    from waggle.config import DEV_SYNTHETIC_OIDC_SUB

    return (
        await session.execute(select(User.id).where(User.oidc_sub == DEV_SYNTHETIC_OIDC_SUB))
    ).scalar_one()


def _client_as(app, sub_payload: dict) -> AsyncClient:
    settings = get_settings()
    token = sign_session(settings.secret_key.get_secret_value(), sub_payload)
    client = AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://testserver",
        headers={"Origin": "http://localhost:5173"},
    )
    client.cookies.set("waggle_session", token)
    return client


async def _mallory_card(session, oidc_user) -> Card:
    account = ConnectedAccount(
        user_id=oidc_user.id,
        provider="mattermost",
        base_url="https://mm.example",
        token_encrypted=encrypt_token("tok", get_settings().secret_key.get_secret_value()),
        meta={"user_id": "mm-mallory"},
        status="ok",
    )
    session.add(account)
    await session.flush()
    card = Card(
        user_id=oidc_user.id,
        account_id=account.id,
        source="mattermost",
        source_id="p-mallory",
        track="todo",
        position=10,
        source_data={"channel_id": "c-mallory"},
    )
    session.add(card)
    await session.commit()
    await session.refresh(card)
    return card


@pytest.mark.asyncio
async def test_a_second_user_cannot_spend_alices_ref(
    isolated_data_dir,
    app_with_session,
    session,
    user_id,
    oidc_user,
    oidc_session_for_user,
) -> None:
    """Alice parks a file; Mallory tries every route that takes a ref. All refused,
    Alice's file untouched."""
    alice = _client_as(app_with_session, {"sub": "waggle-user"})
    mallory = _client_as(
        app_with_session,
        {"user_id": str(oidc_user.id), "oidc_session_id": str(oidc_session_for_user.id)},
    )
    try:
        upload = await alice.post(
            "/api/outgoing-files",
            files={"file": ("secret.txt", b"alice-only", "text/plain")},
        )
        assert upload.status_code == 201
        ref = upload.json()["ref"]
        assert (await _synthetic_user_id(session)) == user_id  # sanity: Alice is the owner

        card = await _mallory_card(session, oidc_user)

        draft = await mallory.put(
            f"/api/cards/{card.id}/draft",
            json={"content": "gimme", "file_refs": [ref]},
        )
        assert draft.status_code == 400

        sched = await mallory.post(
            f"/api/cards/{card.id}/scheduled-posts",
            json={"content": "later", "scheduled_at": _future_iso(), "file_refs": [ref]},
        )
        assert sched.status_code == 400

        deleted = await mallory.delete(f"/api/outgoing-files/{ref}")
        assert deleted.status_code == 204  # idempotent by contract...

        # ...but Alice's bytes survived, and no row of Mallory's holds the ref.
        assert outgoing_files.read_file_bytes(ref, user_id)[1] == b"alice-only"
        rows = (
            (
                await session.execute(
                    select(OutgoingPost).where(OutgoingPost.user_id == oidc_user.id)
                )
            )
            .scalars()
            .all()
        )
        assert all(ref not in {f.get("ref") for f in (r.files or [])} for r in rows)

        # And Alice can still attach her own ref: the guard is ownership, not a blanket 400.
        own_card = await _seed_card(session, user_id, sid="p-alice")
        ok = await alice.put(
            f"/api/cards/{own_card.id}/draft",
            json={"content": "mine", "file_refs": [ref]},
        )
        assert ok.status_code == 200
    finally:
        await alice.aclose()
        await mallory.aclose()


@pytest.mark.asyncio
async def test_the_upload_endpoint_enforces_the_parked_quota_from_settings(
    isolated_data_dir,
    logged_in_client: AsyncClient,
    monkeypatch,
) -> None:
    """End-to-end: the endpoint threads settings.max_parked_bytes_per_user through.

    Not the store_upload stub the other quota test uses - this proves the wiring, which
    a mutation dropping quota_bytes= from the endpoint would otherwise leave green.
    """
    monkeypatch.setenv("WAGGLE_MAX_PARKED_BYTES_PER_USER", "100")
    get_settings.cache_clear()

    under = await logged_in_client.post(
        "/api/outgoing-files",
        files={"file": ("a.bin", b"x" * 80, "application/octet-stream")},
    )
    assert under.status_code == 201

    over = await logged_in_client.post(
        "/api/outgoing-files",
        files={"file": ("b.bin", b"x" * 80, "application/octet-stream")},
    )
    assert over.status_code == 413
    assert "geparkeerd" in over.json()["detail"]


@pytest.mark.asyncio
async def test_a_linked_servers_huge_limit_cannot_raise_the_hard_cap(
    isolated_data_dir,
    logged_in_client: AsyncClient,
    session,
    user_id,
    monkeypatch,
) -> None:
    """A malicious server advertising 10 GB must not let a 10 GB body be buffered.

    The dynamic server limit may only lower the cap; the operator ceiling bounds it.
    """
    account = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url="https://evil.example",
        token_encrypted=encrypt_token("tok", get_settings().secret_key.get_secret_value()),
        meta={"user_id": "mm-me", "mm_max_file_size": 10 * 1024 * 1024 * 1024},
        status="ok",
    )
    session.add(account)
    await session.commit()

    monkeypatch.setenv("WAGGLE_ABSOLUTE_MAX_UPLOAD_BYTES", "1000")
    get_settings.cache_clear()

    resp = await logged_in_client.post(
        "/api/outgoing-files",
        files={"file": ("big.bin", b"x" * 2000, "application/octet-stream")},
    )
    assert resp.status_code == 413


@pytest.mark.asyncio
async def test_a_bogus_advertised_limit_falls_back_to_the_default(
    isolated_data_dir,
    logged_in_client: AsyncClient,
    session,
    user_id,
) -> None:
    """A server meta with an unparseable or non-positive MaxFileSize is ignored.

    It must not crash the upload or become a zero-byte ceiling that rejects everything;
    the account simply does not contribute a limit and the default applies.
    """
    for bad in ("not-a-number", 0, -5, ["nonsense"], {"a": 1}):
        account = ConnectedAccount(
            user_id=user_id,
            provider="mattermost",
            base_url=f"https://mm-{bad}.example",
            token_encrypted=encrypt_token("tok", get_settings().secret_key.get_secret_value()),
            meta={"user_id": "mm-me", "mm_max_file_size": bad},
            status="ok",
        )
        session.add(account)
    await session.commit()

    resp = await logged_in_client.post(
        "/api/outgoing-files",
        files={"file": ("small.txt", b"x" * 10, "text/plain")},
    )
    assert resp.status_code == 201


@pytest.mark.asyncio
async def test_a_full_disk_answers_507_not_500(
    isolated_data_dir,
    logged_in_client: AsyncClient,
    monkeypatch,
) -> None:
    """ENOSPC anywhere in the upload path reads as 507.

    store_upload's disk-free guard can pass and the write still fail. The
    app-level handler is what keeps that from being a 500.
    """
    from waggle.services import outgoing_files

    def raise_enospc(**kwargs):
        raise OSError(errno.ENOSPC, "No space left on device")

    monkeypatch.setattr(outgoing_files, "store_upload", raise_enospc)

    resp = await logged_in_client.post(
        "/api/outgoing-files",
        files={"file": ("x.bin", b"x" * 10, "application/octet-stream")},
    )
    assert resp.status_code == 507
    assert "opslagruimte" in resp.json()["detail"]


@pytest.mark.asyncio
async def test_a_disk_that_fills_up_while_receiving_answers_507(
    isolated_data_dir,
    logged_in_client: AsyncClient,
    monkeypatch,
) -> None:
    """The spooling itself runs out of room, before the handler is reached."""
    from starlette.datastructures import UploadFile

    async def raise_enospc(self, data):
        raise OSError(errno.ENOSPC, "No space left on device")

    monkeypatch.setattr(UploadFile, "write", raise_enospc)

    resp = await logged_in_client.post(
        "/api/outgoing-files",
        files={"file": ("x.bin", b"x" * 10, "application/octet-stream")},
    )
    assert resp.status_code == 507
    assert "opslagruimte" in resp.json()["detail"]


@pytest.mark.asyncio
async def test_another_oserror_is_not_dressed_up_as_a_full_disk(
    isolated_data_dir,
    logged_in_client: AsyncClient,
    monkeypatch,
) -> None:
    """Only ENOSPC maps to 507; any other OSError stays a server error."""
    from waggle.services import outgoing_files

    def raise_eacces(**kwargs):
        raise OSError(errno.EACCES, "Permission denied")

    monkeypatch.setattr(outgoing_files, "store_upload", raise_eacces)

    with pytest.raises(OSError, match="Permission denied"):
        await logged_in_client.post(
            "/api/outgoing-files",
            files={"file": ("x.bin", b"x" * 10, "application/octet-stream")},
        )


# --- a draft id is not a scheduled post -------------------------------------


@pytest.mark.asyncio
async def test_scheduled_routes_treat_a_draft_id_as_not_found(
    logged_in_client: AsyncClient, session, user_id
) -> None:
    """A draft shares the outgoing_posts id space, and these routes must refuse it.

    Before this, PATCH answered 200 with state='draft', rewrote the draft's
    content and stamped a scheduled_at on a row nothing will ever send.
    """
    card = await _seed_card(session, user_id, sid="p-draft-id")
    put = await logged_in_client.put(
        f"/api/cards/{card.id}/draft", json={"content": "hallo", "file_refs": []}
    )
    assert put.status_code == 200
    draft_id = put.json()["id"]

    patch = await logged_in_client.patch(
        f"/api/scheduled-posts/{draft_id}",
        json={"content": "gepatcht", "scheduled_at": _future_iso()},
    )
    assert patch.status_code == 404

    send_now = await logged_in_client.post(f"/api/scheduled-posts/{draft_id}/send-now")
    assert send_now.status_code == 404

    cancel = await logged_in_client.delete(f"/api/scheduled-posts/{draft_id}")
    assert cancel.status_code == 404

    row = (
        await session.execute(select(OutgoingPost).where(OutgoingPost.id == uuid.UUID(draft_id)))
    ).scalar_one()
    assert row.state == OutgoingState.DRAFT
    assert row.content == "hallo"
    assert row.scheduled_at is None

    # Without this, three 404s cannot tell a working guard from a route that
    # answers 404 for everything.
    created = await logged_in_client.post(
        f"/api/cards/{card.id}/scheduled-posts",
        json={"content": "wel gepland", "scheduled_at": _future_iso()},
    )
    assert created.status_code == 201
    still_works = await logged_in_client.patch(
        f"/api/scheduled-posts/{created.json()['id']}", json={"content": "aangepast"}
    )
    assert still_works.status_code == 200


# --- edit hold --------------------------------------------------------------


async def _seed_scheduled_op(session, user_id, state=OutgoingState.SCHEDULED) -> OutgoingPost:
    card = await _seed_card(session, user_id, sid=f"p-hold-{uuid.uuid4().hex[:6]}")
    op = OutgoingPost(
        user_id=user_id,
        card_id=card.id,
        state=state,
        content="x",
        scheduled_at=datetime.now(UTC) + timedelta(hours=1),
    )
    session.add(op)
    await session.commit()
    return op


@pytest.mark.asyncio
async def test_edit_hold_post_sets_editing_until(
    logged_in_client: AsyncClient, session, user_id
) -> None:
    op = await _seed_scheduled_op(session, user_id)
    r = await logged_in_client.post(f"/api/scheduled-posts/{op.id}/edit-hold")
    assert r.status_code == 204
    await session.refresh(op)
    assert op.editing_until is not None
    assert op.editing_until > datetime.now(UTC)


@pytest.mark.asyncio
async def test_outbox_lists_the_edit_hold(logged_in_client: AsyncClient, session, user_id) -> None:
    """The app-wide warning for a forgotten edit dialog reads it from the list."""
    op = await _seed_scheduled_op(session, user_id)
    r = await logged_in_client.get("/api/scheduled-posts?state=all")
    assert next(p for p in r.json()["items"] if p["id"] == str(op.id))["editing_until"] is None

    await logged_in_client.post(f"/api/scheduled-posts/{op.id}/edit-hold")
    r = await logged_in_client.get("/api/scheduled-posts?state=all")
    held = next(p for p in r.json()["items"] if p["id"] == str(op.id))["editing_until"]
    assert datetime.fromisoformat(held) > datetime.now(UTC)


@pytest.mark.asyncio
async def test_edit_hold_post_410_when_sent(
    logged_in_client: AsyncClient, session, user_id
) -> None:
    op = await _seed_scheduled_op(session, user_id, state=OutgoingState.SENT)
    r = await logged_in_client.post(f"/api/scheduled-posts/{op.id}/edit-hold")
    assert r.status_code == 410


@pytest.mark.asyncio
async def test_edit_hold_post_404_when_unknown(logged_in_client: AsyncClient) -> None:
    r = await logged_in_client.post(f"/api/scheduled-posts/{uuid.uuid4()}/edit-hold")
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_edit_hold_404_for_other_users_post(
    logged_in_client: AsyncClient, session, user_id
) -> None:
    from waggle.models.base import utcnow

    other = User(
        oidc_sub="other-hold-sub",
        email="other-hold@example.com",
        terms_accepted_at=utcnow(),
        terms_version=1,
    )
    session.add(other)
    await session.flush()
    other_card = Card(
        user_id=other.id,
        source="mattermost",
        source_id="other-hold-card",
        track="todo",
        position=1,
        source_data={"channel_id": "c"},
    )
    session.add(other_card)
    await session.flush()
    other_op = OutgoingPost(
        user_id=other.id,
        card_id=other_card.id,
        state=OutgoingState.SCHEDULED,
        content="secret",
        scheduled_at=datetime.now(UTC) + timedelta(hours=1),
    )
    session.add(other_op)
    await session.commit()

    r = await logged_in_client.post(f"/api/scheduled-posts/{other_op.id}/edit-hold")
    assert r.status_code == 404
    r = await logged_in_client.delete(f"/api/scheduled-posts/{other_op.id}/edit-hold")
    assert r.status_code == 404
    await session.refresh(other_op)
    assert other_op.editing_until is None


@pytest.mark.asyncio
async def test_edit_hold_delete_clears(logged_in_client: AsyncClient, session, user_id) -> None:
    op = await _seed_scheduled_op(session, user_id)
    r = await logged_in_client.post(f"/api/scheduled-posts/{op.id}/edit-hold")
    assert r.status_code == 204
    r = await logged_in_client.delete(f"/api/scheduled-posts/{op.id}/edit-hold")
    assert r.status_code == 204
    await session.refresh(op)
    assert op.editing_until is None


@pytest.mark.asyncio
async def test_edit_hold_delete_404_when_unknown(logged_in_client: AsyncClient) -> None:
    r = await logged_in_client.delete(f"/api/scheduled-posts/{uuid.uuid4()}/edit-hold")
    assert r.status_code == 404
