"""Integration tests for POST /api/cards/{card_id}/reply.

The immediate-reply path now speaks refs, not MM file_ids: it uploads the parked
bytes to Mattermost at send-time through the same helper the tick-loop uses. The old
POST /{card_id}/files route (upload straight to MM, hand back a file_id) is gone.
"""

from unittest.mock import AsyncMock

import pytest
from httpx import AsyncClient

from waggle.config import get_settings
from waggle.crypto import encrypt_token
from waggle.integrations.mattermost import MMFileUploaded, MMPost
from waggle.models import Card, ConnectedAccount
from waggle.services import outgoing_files


@pytest.fixture(autouse=True)
def _isolated_data_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("WAGGLE_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("WAGGLE_ALLOWED_ORIGINS", "http://localhost:5173")
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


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


async def _seed_card(session, user_id: str, account: ConnectedAccount | None = None) -> Card:
    c = Card(
        user_id=user_id,
        account_id=account.id if account is not None else None,
        source="mattermost",
        source_id="p-1",
        track="inbox",
        position=100,
        thread_root_id="root-post",  # so create_reply does not fetch a thread
        source_data={"channel_id": "chan-1", "message": "hi"},
    )
    session.add(c)
    await session.commit()
    await session.refresh(c)
    return c


def _create_post_stub(monkeypatch) -> AsyncMock:
    fake = AsyncMock(
        return_value=MMPost(
            id="post-new",
            channel_id="chan-1",
            user_id="u-1",
            message="hoi",
            create_at_ms=1700000000000,
            root_id="root-post",
        )
    )
    monkeypatch.setattr("waggle.api.cards.MattermostClient.create_post", fake, raising=True)
    return fake


@pytest.mark.asyncio
async def test_reply_happy_path_caches_thread_root(
    logged_in_client: AsyncClient,
    session,
    user_id,
    monkeypatch,
):
    account = await _seed_mm_account(session, user_id)
    card = Card(
        user_id=user_id,
        account_id=account.id,
        source="mattermost",
        source_id="p-1",
        track="inbox",
        position=100,
        source_data={"channel_id": "chan-1"},
    )
    session.add(card)
    await session.commit()
    await session.refresh(card)
    assert card.thread_root_id is None

    monkeypatch.setattr(
        "waggle.api.cards.MattermostClient.get_thread",
        AsyncMock(
            return_value={
                "order": ["root-post", "p-1"],
                "posts": {
                    "root-post": {"id": "root-post", "root_id": ""},
                    "p-1": {"id": "p-1", "root_id": "root-post"},
                },
            }
        ),
        raising=True,
    )
    create_fake = _create_post_stub(monkeypatch)

    r = await logged_in_client.post(
        f"/api/cards/{card.id}/reply",
        json={"message": "hoi", "file_refs": []},
    )
    assert r.status_code == 201, r.text
    assert r.json()["post_id"] == "post-new"

    await session.refresh(card)
    assert card.thread_root_id == "root-post"
    kwargs = create_fake.await_args.kwargs
    assert kwargs["root_id"] == "root-post"
    assert kwargs["file_ids"] == []


@pytest.mark.asyncio
async def test_reply_uploads_a_parked_ref_and_attaches_it(
    logged_in_client: AsyncClient,
    session,
    user_id,
    monkeypatch,
):
    """A reply with a ref uploads the bytes to MM at send-time and attaches the id."""
    account = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account)

    stored = outgoing_files.store_upload(
        user_id=user_id, filename="a.txt", content=b"hello", mime="text/plain"
    )

    upload_fake = AsyncMock(
        return_value=MMFileUploaded(id="mm-file-1", name="a.txt", mime_type="text/plain", size=5)
    )
    monkeypatch.setattr("waggle.api.cards.MattermostClient.upload_file", upload_fake, raising=True)
    create_fake = _create_post_stub(monkeypatch)

    r = await logged_in_client.post(
        f"/api/cards/{card.id}/reply",
        json={"message": "met bijlage", "file_refs": [stored.ref]},
    )
    assert r.status_code == 201, r.text

    upload_fake.assert_awaited_once()
    assert create_fake.await_args.kwargs["file_ids"] == ["mm-file-1"]

    # Sending an attachment to MM is audited (data leaving to a third party).
    from sqlalchemy import select

    from waggle.models.audit_event import AuditEvent

    events = (
        (
            await session.execute(
                select(AuditEvent).where(AuditEvent.event_type == "outgoing_attachment_sent")
            )
        )
        .scalars()
        .all()
    )
    assert len(events) == 1
    assert events[0].detail_json["count"] == 1

    # The reply is out and nothing else holds the ref, so it is cleaned up.
    with pytest.raises(outgoing_files.FileNotFoundLocalError):
        outgoing_files.stat_ref(stored.ref, user_id)


@pytest.mark.asyncio
async def test_reply_with_a_foreign_ref_is_rejected(
    logged_in_client: AsyncClient,
    session,
    user_id,
    monkeypatch,
):
    """A ref belonging to someone else is a 400, same as a missing one."""
    account = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account)
    stored = outgoing_files.store_upload(
        user_id="someone-else", filename="x.txt", content=b"x", mime="text/plain"
    )
    _create_post_stub(monkeypatch)

    r = await logged_in_client.post(
        f"/api/cards/{card.id}/reply",
        json={"message": "x", "file_refs": [stored.ref]},
    )
    assert r.status_code == 400
    assert "Deze bijlage is niet gevonden" in r.json()["detail"]


@pytest.mark.asyncio
async def test_reply_uses_cached_thread_root_id(
    logged_in_client: AsyncClient,
    session,
    user_id,
    monkeypatch,
):
    account = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account)  # thread_root_id already "root-post"

    thread_fake = AsyncMock()  # must NOT be called
    monkeypatch.setattr("waggle.api.cards.MattermostClient.get_thread", thread_fake, raising=True)
    create_fake = _create_post_stub(monkeypatch)

    r = await logged_in_client.post(
        f"/api/cards/{card.id}/reply",
        json={"message": "test", "file_refs": []},
    )
    assert r.status_code == 201
    thread_fake.assert_not_awaited()
    assert create_fake.await_args.kwargs["root_id"] == "root-post"


@pytest.mark.asyncio
async def test_reply_forwards_idempotency_key_as_pending_post_id(
    logged_in_client: AsyncClient,
    session,
    user_id,
    monkeypatch,
):
    """The key goes to MM as pending_post_id, so a user retry after a lost
    response dedupes server-side instead of double-posting."""
    account = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account)
    create_fake = _create_post_stub(monkeypatch)

    r = await logged_in_client.post(
        f"/api/cards/{card.id}/reply",
        json={"message": "hoi", "file_refs": [], "idempotency_key": "reply-1234-abcd"},
    )
    assert r.status_code == 201, r.text
    assert create_fake.await_args.kwargs["pending_post_id"] == "reply-1234-abcd"


@pytest.mark.asyncio
async def test_reply_without_idempotency_key_sends_none(
    logged_in_client: AsyncClient,
    session,
    user_id,
    monkeypatch,
):
    """The field is optional: absent key = no pending_post_id (current behavior)."""
    account = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account)
    create_fake = _create_post_stub(monkeypatch)

    r = await logged_in_client.post(
        f"/api/cards/{card.id}/reply",
        json={"message": "hoi", "file_refs": []},
    )
    assert r.status_code == 201, r.text
    assert create_fake.await_args.kwargs["pending_post_id"] is None


@pytest.mark.asyncio
async def test_reply_rejects_malformed_idempotency_key(
    logged_in_client: AsyncClient,
    session,
    user_id,
    monkeypatch,
):
    account = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account)
    _create_post_stub(monkeypatch)

    for bad in ["kort", "spaties niet ok", "x" * 65]:
        r = await logged_in_client.post(
            f"/api/cards/{card.id}/reply",
            json={"message": "x", "file_refs": [], "idempotency_key": bad},
        )
        assert r.status_code == 422, bad


@pytest.mark.asyncio
async def test_reply_rejects_more_than_10_refs(logged_in_client: AsyncClient, session, user_id):
    account = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account)
    r = await logged_in_client.post(
        f"/api/cards/{card.id}/reply",
        json={"message": "x", "file_refs": ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k"]},
    )
    assert r.status_code == 422  # Pydantic max_length on file_refs


@pytest.mark.asyncio
async def test_reply_requires_auth(client: AsyncClient, session, user_id):
    card = await _seed_card(session, user_id)
    r = await client.post(
        f"/api/cards/{card.id}/reply",
        json={"message": "x", "file_refs": []},
    )
    assert r.status_code == 401


@pytest.mark.asyncio
async def test_the_direct_to_mm_files_route_is_gone(
    logged_in_client: AsyncClient, session, user_id
):
    """POST /api/cards/{id}/files was retired: refs are the one upload currency now."""
    account = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account)
    r = await logged_in_client.post(
        f"/api/cards/{card.id}/files",
        files={"file": ("x.png", b"px", "image/png")},
    )
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_reply_to_the_channel_posts_without_a_thread_root(
    logged_in_client: AsyncClient,
    session,
    user_id,
    monkeypatch,
):
    account = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account)  # thread_root_id already "root-post"
    create_fake = _create_post_stub(monkeypatch)

    r = await logged_in_client.post(
        f"/api/cards/{card.id}/reply",
        json={"message": "nieuw onderwerp", "destination": "channel"},
    )
    assert r.status_code == 201, r.text
    assert create_fake.await_args.kwargs["root_id"] is None


@pytest.mark.asyncio
async def test_reply_defaults_to_the_thread(
    logged_in_client: AsyncClient,
    session,
    user_id,
    monkeypatch,
):
    account = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account)  # thread_root_id already "root-post"
    create_fake = _create_post_stub(monkeypatch)

    r = await logged_in_client.post(
        f"/api/cards/{card.id}/reply",
        json={"message": "in de thread"},
    )
    assert r.status_code == 201, r.text
    assert create_fake.await_args.kwargs["root_id"] == "root-post"


@pytest.mark.asyncio
async def test_reply_to_the_channel_with_an_attachment_records_channel_mode(
    logged_in_client: AsyncClient,
    session,
    user_id,
    monkeypatch,
):
    account = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account)
    stored = outgoing_files.store_upload(
        user_id=user_id, filename="a.txt", content=b"hello", mime="text/plain"
    )
    upload_fake = AsyncMock(
        return_value=MMFileUploaded(id="mm-file-1", name="a.txt", mime_type="text/plain", size=5)
    )
    monkeypatch.setattr("waggle.api.cards.MattermostClient.upload_file", upload_fake, raising=True)
    _create_post_stub(monkeypatch)

    r = await logged_in_client.post(
        f"/api/cards/{card.id}/reply",
        json={"message": "met bijlage", "file_refs": [stored.ref], "destination": "channel"},
    )
    assert r.status_code == 201, r.text

    from sqlalchemy import select

    from waggle.models.audit_event import AuditEvent

    events = (
        (
            await session.execute(
                select(AuditEvent).where(AuditEvent.event_type == "outgoing_attachment_sent")
            )
        )
        .scalars()
        .all()
    )
    assert events[0].detail_json["mode"] == "channel"


@pytest.mark.asyncio
async def test_reply_with_a_ref_whose_bytes_vanished_returns_400(
    logged_in_client: AsyncClient,
    session,
    user_id,
    monkeypatch,
):
    """A ref validated at request time but gone from disk at send time -> 400, not 500."""
    account = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account)
    stored = outgoing_files.store_upload(
        user_id=user_id, filename="a.txt", content=b"hi", mime="text/plain"
    )
    # Remove the payload but keep the .meta.json sidecar, so ownership validation
    # passes and the failure only surfaces when the runner reads the bytes to upload.
    from pathlib import Path

    from waggle.config import get_settings as _gs

    (Path(_gs().data_dir) / "outgoing-files" / stored.ref / "a.txt").unlink()
    _create_post_stub(monkeypatch)

    r = await logged_in_client.post(
        f"/api/cards/{card.id}/reply",
        json={"message": "x", "file_refs": [stored.ref]},
    )
    assert r.status_code == 400
    assert "niet meer op de server" in r.json()["detail"]
