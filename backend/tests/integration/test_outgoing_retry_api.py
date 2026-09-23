"""Integration tests for POST /api/scheduled-posts/{id}/retry."""

from datetime import UTC, datetime, timedelta

import pytest
from httpx import AsyncClient

from waggle.config import get_settings
from waggle.crypto import encrypt_token
from waggle.models import ConnectedAccount, OutgoingPost
from waggle.models.outgoing_post import CancellationReason, OutgoingState


@pytest.fixture(autouse=True)
def isolated_data_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("WAGGLE_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("WAGGLE_ALLOWED_ORIGINS", "http://localhost:5173")
    get_settings.cache_clear()
    return tmp_path


async def _account(session, user_id) -> ConnectedAccount:
    secret = get_settings().secret_key.get_secret_value()
    acc = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url="https://mm.example/api/v4",
        token_encrypted=encrypt_token("t", secret),
        status="ok",
        meta={"user_id": "u1"},
    )
    session.add(acc)
    await session.flush()
    return acc


async def _reply(session, user_id, **overrides) -> OutgoingPost:
    """A card-less Postvak reply: its route and thread live on the row itself."""
    acc = await _account(session, user_id)
    fields = {
        "user_id": user_id,
        "account_id": acc.id,
        "channel_id": "chan-1",
        "root_id": "root-1",
        "state": OutgoingState.FAILED,
        "content": "antwoord",
        "scheduled_at": datetime.now(UTC) - timedelta(hours=2),
        "sending_attempts": 5,
        "cancellation_reason": CancellationReason.MM_FAILURE,
        "cancellation_detail": "Mattermost was tijdelijk niet bereikbaar",
        "last_error": "HTTP 502",
        "abort_on_thread_change": True,
        "thread_baseline": {"root_post_id": "root-1", "reply_ids": []},
    }
    fields.update(overrides)
    op = OutgoingPost(**fields)
    session.add(op)
    await session.commit()
    return op


@pytest.mark.asyncio
async def test_retry_puts_a_failed_reply_back_in_the_queue_due_now(
    logged_in_client: AsyncClient, session, user_id
):
    op = await _reply(session, user_id)

    r = await logged_in_client.post(f"/api/scheduled-posts/{op.id}/retry")

    assert r.status_code == 200
    body = r.json()
    assert body["state"] == "scheduled"
    assert datetime.fromisoformat(body["scheduled_at"]) <= datetime.now(UTC)
    await session.refresh(op)
    assert op.state == OutgoingState.SCHEDULED
    assert op.root_id == "root-1"
    assert op.sending_attempts == 0
    assert op.cancellation_reason is None
    assert op.cancellation_detail is None
    assert op.last_error is None
    assert op.abort_on_thread_change is False
    assert op.thread_baseline is None


@pytest.mark.asyncio
async def test_retry_takes_a_system_cancelled_row_too(
    logged_in_client: AsyncClient, session, user_id
):
    op = await _reply(
        session,
        user_id,
        state=OutgoingState.CANCELLED,
        cancellation_reason=CancellationReason.THREAD_CHANGED,
    )

    r = await logged_in_client.post(f"/api/scheduled-posts/{op.id}/retry")

    assert r.status_code == 200
    await session.refresh(op)
    assert op.state == OutgoingState.SCHEDULED


@pytest.mark.asyncio
async def test_retry_leaves_a_waiting_row_alone(logged_in_client: AsyncClient, session, user_id):
    later = datetime.now(UTC) + timedelta(hours=1)
    op = await _reply(
        session,
        user_id,
        state=OutgoingState.SCHEDULED,
        scheduled_at=later,
        cancellation_reason=None,
        cancellation_detail=None,
        last_error=None,
    )

    r = await logged_in_client.post(f"/api/scheduled-posts/{op.id}/retry")

    assert r.status_code == 200
    await session.refresh(op)
    assert op.scheduled_at == later
    assert op.abort_on_thread_change is True


@pytest.mark.asyncio
@pytest.mark.parametrize("state", [OutgoingState.SENT, OutgoingState.SENDING])
async def test_retry_410_once_the_row_went_out(
    logged_in_client: AsyncClient, session, user_id, state
):
    op = await _reply(session, user_id, state=state)

    r = await logged_in_client.post(f"/api/scheduled-posts/{op.id}/retry")

    assert r.status_code == 410


@pytest.mark.asyncio
async def test_retry_409_for_a_row_without_a_route(logged_in_client: AsyncClient, session, user_id):
    # The import path stores an unroutable new message straight as failed.
    op = await _reply(session, user_id, account_id=None, root_id=None)

    r = await logged_in_client.post(f"/api/scheduled-posts/{op.id}/retry")

    assert r.status_code == 409
    await session.refresh(op)
    assert op.state == OutgoingState.FAILED


@pytest.mark.asyncio
async def test_retry_404_for_an_unknown_row(logged_in_client: AsyncClient):
    r = await logged_in_client.post(
        "/api/scheduled-posts/00000000-0000-0000-0000-000000000000/retry"
    )
    assert r.status_code == 404


@pytest.mark.asyncio
@pytest.mark.parametrize("state", [OutgoingState.FAILED, OutgoingState.CANCELLED])
async def test_dismiss_removes_a_stopped_row_and_its_files(
    logged_in_client: AsyncClient, session, user_id, state
):
    from waggle.services import outgoing_files

    ref = outgoing_files.store_upload(
        user_id=user_id, filename="a.txt", content=b"x", mime="text/plain"
    ).ref
    files = [{"ref": ref, "name": "a.txt", "mime": "text/plain", "size": 1}]
    op = await _reply(session, user_id, state=state, files=files)
    op_id = op.id

    r = await logged_in_client.post(f"/api/scheduled-posts/{op_id}/dismiss")

    assert r.status_code == 204
    session.expunge_all()
    assert await session.get(OutgoingPost, op_id) is None
    with pytest.raises(outgoing_files.FileNotFoundLocalError):
        outgoing_files.stat_ref(ref, user_id)


@pytest.mark.asyncio
async def test_dismiss_keeps_a_file_a_draft_still_holds(
    logged_in_client: AsyncClient, session, user_id, isolated_data_dir
):
    from waggle.services import outgoing_files

    ref = outgoing_files.store_upload(
        user_id=user_id, filename="a.txt", content=b"x", mime="text/plain"
    ).ref
    files = [{"ref": ref, "name": "a.txt", "mime": "text/plain", "size": 1}]
    op = await _reply(session, user_id, files=files)
    session.add(OutgoingPost(user_id=user_id, state=OutgoingState.DRAFT, files=files))
    await session.commit()

    r = await logged_in_client.post(f"/api/scheduled-posts/{op.id}/dismiss")

    assert r.status_code == 204
    assert outgoing_files.stat_ref(ref, user_id).ref == ref


@pytest.mark.asyncio
@pytest.mark.parametrize("state", [OutgoingState.SCHEDULED, OutgoingState.SENDING])
async def test_dismiss_409_while_the_row_is_still_live(
    logged_in_client: AsyncClient, session, user_id, state
):
    op = await _reply(session, user_id, state=state)

    r = await logged_in_client.post(f"/api/scheduled-posts/{op.id}/dismiss")

    assert r.status_code == 409


@pytest.mark.asyncio
async def test_dismiss_404_for_an_unknown_row(logged_in_client: AsyncClient):
    r = await logged_in_client.post(
        "/api/scheduled-posts/00000000-0000-0000-0000-000000000000/dismiss"
    )
    assert r.status_code == 404
