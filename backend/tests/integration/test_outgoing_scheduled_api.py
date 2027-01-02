"""Integration tests for /api/scheduled-posts and /api/cards/{id}/scheduled-posts."""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy import select

from waggle.config import get_settings
from waggle.models import Card, OutgoingPost
from waggle.models.outgoing_post import (
    CancellationReason,
    OutgoingDestination,
    OutgoingState,
)


@pytest.fixture(autouse=True)
def isolated_data_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("WAGGLE_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("WAGGLE_ALLOWED_ORIGINS", "http://localhost:5173")
    get_settings.cache_clear()
    return tmp_path


async def _seed_card(session, user_id: str, sid: str = "p-sched") -> Card:
    from waggle.models import ConnectedAccount

    account_id = (
        await session.execute(
            select(ConnectedAccount.id).where(
                ConnectedAccount.user_id == user_id,
                ConnectedAccount.provider == "mattermost",
            )
        )
    ).scalar_one_or_none()
    c = Card(
        user_id=user_id,
        account_id=account_id,
        source="mattermost",
        source_id=sid,
        track="todo",
        position=100,
        source_data={"channel_id": "chan-1"},
    )
    session.add(c)
    await session.commit()
    await session.refresh(c)
    return c


def _future_iso(seconds: int = 600) -> str:
    return (datetime.now(UTC) + timedelta(seconds=seconds)).isoformat()


@pytest.mark.asyncio
async def test_abort_on_thread_change_snapshots_baseline(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    """Creating with abort_on_thread_change=True must snapshot the live MM
    thread; without that snapshot the runner has nothing to compare to and
    abort silently does nothing."""
    from unittest.mock import AsyncMock

    from waggle.crypto import encrypt_token
    from waggle.integrations import mattermost as mm_module
    from waggle.models import ConnectedAccount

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
    card.thread_root_id = "root-1"
    await session.commit()

    fake_thread = AsyncMock(
        return_value={
            "order": ["root-1", "r-a"],
            "posts": {
                "root-1": {"id": "root-1", "root_id": "", "update_at": 100},
                "r-a": {"id": "r-a", "root_id": "root-1", "update_at": 200},
            },
        }
    )
    monkeypatch.setattr(mm_module.MattermostClient, "get_thread", fake_thread)

    r = await logged_in_client.post(
        f"/api/cards/{card.id}/scheduled-posts",
        json={
            "content": "morgen",
            "scheduled_at": _future_iso(3600),
            "abort_on_thread_change": True,
            "file_refs": [],
        },
    )
    assert r.status_code == 201, r.text
    op_id = r.json()["id"]

    op = await session.get(OutgoingPost, op_id)
    await session.refresh(op)
    assert op.thread_baseline is not None
    assert op.thread_baseline["root_post_id"] == "root-1"
    assert op.thread_baseline["reply_ids"] == ["r-a"]
    assert op.thread_baseline["reply_update_at_ms"] == [200]


@pytest.mark.asyncio
async def test_channel_destined_post_skips_the_thread_baseline_snapshot(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    """abort_on_thread_change with destination=channel must not fetch the thread:
    the runner ignores thread_baseline for a channel-destined row, so snapshotting
    it is a pointless MM round trip."""
    from unittest.mock import AsyncMock

    from waggle.crypto import encrypt_token
    from waggle.integrations import mattermost as mm_module
    from waggle.models import ConnectedAccount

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
    card.thread_root_id = "root-1"
    await session.commit()

    fake_thread = AsyncMock()
    monkeypatch.setattr(mm_module.MattermostClient, "get_thread", fake_thread)

    r = await logged_in_client.post(
        f"/api/cards/{card.id}/scheduled-posts",
        json={
            "content": "naar het kanaal",
            "scheduled_at": _future_iso(3600),
            "abort_on_thread_change": True,
            "destination": "channel",
            "file_refs": [],
        },
    )
    assert r.status_code == 201, r.text
    op_id = r.json()["id"]

    fake_thread.assert_not_called()
    op = await session.get(OutgoingPost, op_id)
    await session.refresh(op)
    assert op.thread_baseline is None


async def test_create_scheduled_post_happy_path(logged_in_client: AsyncClient, session, user_id):
    card = await _seed_card(session, user_id)
    body = {
        "content": "morgen 09:00 reactie",
        "scheduled_at": _future_iso(3600),
        "abort_on_thread_change": False,
        "file_refs": [],
    }
    r = await logged_in_client.post(f"/api/cards/{card.id}/scheduled-posts", json=body)
    assert r.status_code == 201, r.text
    payload = r.json()
    assert payload["card_id"] == str(card.id)
    assert payload["state"] == OutgoingState.SCHEDULED
    assert payload["content"] == "morgen 09:00 reactie"


@pytest.mark.asyncio
async def test_create_rejects_past_scheduled_at(logged_in_client: AsyncClient, session, user_id):
    card = await _seed_card(session, user_id)
    body = {
        "content": "x",
        "scheduled_at": (datetime.now(UTC) - timedelta(seconds=10)).isoformat(),
        "abort_on_thread_change": False,
        "file_refs": [],
    }
    r = await logged_in_client.post(f"/api/cards/{card.id}/scheduled-posts", json=body)
    assert r.status_code == 400


@pytest.mark.asyncio
async def test_create_rejects_too_close_to_now(logged_in_client: AsyncClient, session, user_id):
    card = await _seed_card(session, user_id)
    body = {
        "content": "x",
        "scheduled_at": _future_iso(10),  # 10s < 60s minimum
        "abort_on_thread_change": False,
        "file_refs": [],
    }
    r = await logged_in_client.post(f"/api/cards/{card.id}/scheduled-posts", json=body)
    assert r.status_code == 400


@pytest.mark.asyncio
async def test_create_rejects_empty_content_no_files(
    logged_in_client: AsyncClient, session, user_id
):
    card = await _seed_card(session, user_id)
    body = {
        "content": "",
        "scheduled_at": _future_iso(3600),
        "file_refs": [],
    }
    r = await logged_in_client.post(f"/api/cards/{card.id}/scheduled-posts", json=body)
    assert r.status_code == 400


@pytest.mark.asyncio
async def test_idempotency_key_dedupe(logged_in_client: AsyncClient, session, user_id):
    card = await _seed_card(session, user_id)
    body = {
        "content": "dedupe",
        "scheduled_at": _future_iso(3600),
        "abort_on_thread_change": False,
        "file_refs": [],
        "idempotency_key": "k-abc",
    }
    r1 = await logged_in_client.post(f"/api/cards/{card.id}/scheduled-posts", json=body)
    r2 = await logged_in_client.post(f"/api/cards/{card.id}/scheduled-posts", json=body)
    assert r1.status_code == 201
    assert r2.status_code == 201
    assert r1.json()["id"] == r2.json()["id"]

    # Only one row in DB.
    rows = (await session.execute(select(OutgoingPost))).scalars().all()
    assert sum(1 for r in rows if r.state == OutgoingState.SCHEDULED) == 1


@pytest.mark.asyncio
async def test_list_scheduled_for_card(logged_in_client: AsyncClient, session, user_id):
    card = await _seed_card(session, user_id)
    for offset in (3600, 7200):
        await logged_in_client.post(
            f"/api/cards/{card.id}/scheduled-posts",
            json={
                "content": f"msg-{offset}",
                "scheduled_at": _future_iso(offset),
                "abort_on_thread_change": False,
                "file_refs": [],
            },
        )

    r = await logged_in_client.get(f"/api/cards/{card.id}/scheduled-posts")
    assert r.status_code == 200
    items = r.json()["items"]
    assert len(items) == 2
    assert [it["content"] for it in items] == ["msg-3600", "msg-7200"]


@pytest.mark.asyncio
async def test_list_top_level_filters(logged_in_client: AsyncClient, session, user_id):
    card = await _seed_card(session, user_id)
    # scheduled
    r = await logged_in_client.post(
        f"/api/cards/{card.id}/scheduled-posts",
        json={
            "content": "p1",
            "scheduled_at": _future_iso(3600),
            "abort_on_thread_change": False,
            "file_refs": [],
        },
    )
    assert r.status_code == 201

    # cancel one to seed a cancelled row
    r = await logged_in_client.post(
        f"/api/cards/{card.id}/scheduled-posts",
        json={
            "content": "p2",
            "scheduled_at": _future_iso(7200),
            "abort_on_thread_change": False,
            "file_refs": [],
        },
    )
    op_id = r.json()["id"]
    await logged_in_client.delete(f"/api/scheduled-posts/{op_id}")

    r = await logged_in_client.get("/api/scheduled-posts?state=pending")
    assert {it["content"] for it in r.json()["items"]} == {"p1"}

    r = await logged_in_client.get("/api/scheduled-posts?state=cancelled")
    assert {it["content"] for it in r.json()["items"]} == {"p2"}

    r = await logged_in_client.get("/api/scheduled-posts?state=all")
    assert {it["content"] for it in r.json()["items"]} == {"p1", "p2"}


@pytest.mark.asyncio
async def test_cancel_scheduled_returns_204_and_marks_cancelled(
    logged_in_client: AsyncClient, session, user_id
):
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

    r = await logged_in_client.delete(f"/api/scheduled-posts/{op_id}")
    assert r.status_code == 204

    op = await session.get(OutgoingPost, op_id)
    await session.refresh(op)
    assert op.state == OutgoingState.CANCELLED
    assert op.cancellation_reason == CancellationReason.USER


@pytest.mark.asyncio
async def test_cancel_returns_410_when_sending(logged_in_client: AsyncClient, session, user_id):
    card = await _seed_card(session, user_id)
    op = OutgoingPost(
        card_id=card.id,
        user_id=card.user_id,
        state=OutgoingState.SENDING,
        content="x",
        scheduled_at=datetime.now(UTC),
    )
    session.add(op)
    await session.commit()

    r = await logged_in_client.delete(f"/api/scheduled-posts/{op.id}")
    assert r.status_code == 410


@pytest.mark.asyncio
async def test_cancel_returns_404_when_unknown(logged_in_client: AsyncClient):
    r = await logged_in_client.delete(f"/api/scheduled-posts/{uuid.uuid4()}")
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_patch_updates_content_and_time(logged_in_client: AsyncClient, session, user_id):
    card = await _seed_card(session, user_id)
    r = await logged_in_client.post(
        f"/api/cards/{card.id}/scheduled-posts",
        json={
            "content": "old",
            "scheduled_at": _future_iso(3600),
            "abort_on_thread_change": False,
            "file_refs": [],
        },
    )
    op_id = r.json()["id"]

    new_at = _future_iso(7200)
    r = await logged_in_client.patch(
        f"/api/scheduled-posts/{op_id}",
        json={"content": "new", "scheduled_at": new_at},
    )
    assert r.status_code == 200, r.text
    payload = r.json()
    assert payload["content"] == "new"


@pytest.mark.asyncio
async def test_patch_410_when_sending(logged_in_client: AsyncClient, session, user_id):
    card = await _seed_card(session, user_id)
    op = OutgoingPost(
        card_id=card.id,
        user_id=card.user_id,
        state=OutgoingState.SENDING,
        content="x",
    )
    session.add(op)
    await session.commit()

    r = await logged_in_client.patch(f"/api/scheduled-posts/{op.id}", json={"content": "new"})
    assert r.status_code == 410


@pytest.mark.asyncio
async def test_send_now_moves_scheduled_at_into_past(
    logged_in_client: AsyncClient, session, user_id
):
    card = await _seed_card(session, user_id)
    r = await logged_in_client.post(
        f"/api/cards/{card.id}/scheduled-posts",
        json={
            "content": "x",
            "scheduled_at": _future_iso(7200),
            "abort_on_thread_change": False,
            "file_refs": [],
        },
    )
    op_id = r.json()["id"]

    r = await logged_in_client.post(f"/api/scheduled-posts/{op_id}/send-now")
    assert r.status_code == 200
    payload = r.json()
    parsed = datetime.fromisoformat(payload["scheduled_at"])
    assert parsed <= datetime.now(UTC)


@pytest.mark.asyncio
async def test_wipe_done_removes_terminal_only(logged_in_client: AsyncClient, session, user_id):
    card = await _seed_card(session, user_id)
    # 1 scheduled (active), 1 cancelled (terminal), 1 sent (terminal)
    session.add(
        OutgoingPost(
            card_id=card.id,
            user_id=card.user_id,
            state=OutgoingState.SCHEDULED,
            content="active",
            scheduled_at=datetime.now(UTC) + timedelta(hours=1),
        )
    )
    session.add(
        OutgoingPost(
            card_id=card.id, user_id=card.user_id, state=OutgoingState.CANCELLED, content="dead-1"
        )
    )
    session.add(
        OutgoingPost(
            card_id=card.id, user_id=card.user_id, state=OutgoingState.SENT, content="dead-2"
        )
    )
    session.add(
        OutgoingPost(
            card_id=card.id, user_id=card.user_id, state=OutgoingState.FAILED, content="dead-3"
        )
    )
    await session.commit()

    r = await logged_in_client.post("/api/scheduled-posts/wipe-done")
    assert r.status_code == 200
    assert r.json() == {"deleted": 3}

    rows = (await session.execute(select(OutgoingPost))).scalars().all()
    assert len(rows) == 1
    assert rows[0].state == OutgoingState.SCHEDULED


@pytest.mark.asyncio
async def test_send_now_410_when_sending(logged_in_client: AsyncClient, session, user_id):
    card = await _seed_card(session, user_id)
    op = OutgoingPost(
        card_id=card.id, user_id=card.user_id, state=OutgoingState.SENDING, content="x"
    )
    session.add(op)
    await session.commit()

    r = await logged_in_client.post(f"/api/scheduled-posts/{op.id}/send-now")
    assert r.status_code == 410


@pytest.mark.asyncio
async def test_origin_check_rejects_disallowed_origin(client: AsyncClient, session, user_id):
    """CSRF middleware: a POST from a non-allowed Origin must be rejected."""
    card = await _seed_card(session, user_id)
    r = await client.post(
        f"/api/cards/{card.id}/scheduled-posts",
        json={
            "content": "x",
            "scheduled_at": _future_iso(3600),
            "abort_on_thread_change": False,
            "file_refs": [],
        },
        headers={"Origin": "https://evil.example"},
    )
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_a_card_row_carrying_a_channel_of_its_own_is_rejected(session, user_id):
    """The CHECK is the only guard on the write path; the ORM accepts this."""
    from sqlalchemy.exc import IntegrityError

    card = await _seed_card(session, user_id, sid="p-no-chan")
    session.add(
        OutgoingPost(
            user_id=user_id,
            card_id=card.id,
            channel_id="chan-eigen",
            state=OutgoingState.SCHEDULED,
            destination=OutgoingDestination.CHANNEL,
            content="twee routes",
            scheduled_at=datetime.now(UTC) + timedelta(hours=1),
        )
    )
    with pytest.raises(IntegrityError):
        await session.flush()
    await session.rollback()


@pytest.mark.asyncio
async def test_scheduling_to_the_channel_stores_no_channel_of_its_own(
    logged_in_client: AsyncClient, session, user_id
):
    """The route is derived from the card at send time, so none of the card's
    channel columns land on the row - not the id and not the labels beside it."""
    card = await _seed_card(session, user_id, sid="p-chan-raw")
    card.source_data = {
        "channel_id": "chan-2",
        "channel_name": "algemeen",
        "channel_type": "D",
        "channel_display_name": "Noor de Vries",
        "team_display_name": "Team B",
    }
    await session.commit()

    r = await logged_in_client.post(
        f"/api/cards/{card.id}/scheduled-posts",
        json={
            "content": "ook in het kanaal",
            "scheduled_at": _future_iso(3600),
            "destination": "channel",
        },
    )
    assert r.status_code == 201, r.text
    payload = r.json()
    assert payload["destination"] == "channel"
    assert payload["channel_id"] is None
    assert payload["channel_type"] is None
    assert payload["channel_display_name"] is None
    assert payload["team_display_name"] is None


@pytest.mark.asyncio
async def test_scheduling_defaults_to_the_thread_and_stores_no_channel(
    logged_in_client: AsyncClient, session, user_id
):
    card = await _seed_card(session, user_id, sid="p-thread-default")
    r = await logged_in_client.post(
        f"/api/cards/{card.id}/scheduled-posts",
        json={"content": "in de thread", "scheduled_at": _future_iso(3600)},
    )
    assert r.status_code == 201, r.text
    assert r.json()["destination"] == "thread"
    assert r.json()["channel_id"] is None


@pytest.mark.asyncio
async def test_scheduling_to_the_channel_needs_a_channel(
    logged_in_client: AsyncClient, session, user_id
):
    card = await _seed_card(session, user_id, sid="p-chanless")
    card.source_data = {}
    await session.commit()

    r = await logged_in_client.post(
        f"/api/cards/{card.id}/scheduled-posts",
        json={
            "content": "nergens heen",
            "scheduled_at": _future_iso(3600),
            "destination": "channel",
        },
    )
    assert r.status_code == 409, r.text
    assert r.json()["detail"] == "Deze kaart heeft geen kanaal; antwoorden kan niet."


async def _schedule_on_card(client, session, user_id, monkeypatch, *, destination, channel_type):
    from waggle.crypto import encrypt_token
    from waggle.integrations import mattermost as mm_module
    from waggle.integrations.mattermost import MMChannel
    from waggle.models import ConnectedAccount

    account = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url="https://mm.example/api/v4",
        token_encrypted=encrypt_token("t", get_settings().secret_key.get_secret_value()),
        status="ok",
        meta={"user_id": "u1"},
    )
    session.add(account)
    await session.flush()
    card = await _seed_card(session, user_id)
    card.account_id = account.id
    card.thread_root_id = "root-1"
    card.source_data = {"channel_id": "chan-1"}
    await session.commit()

    async def get_channel(self, channel_id, ttl=3600.0):
        if channel_type is None:
            raise RuntimeError("weg")
        return MMChannel(id=channel_id, name="", display_name="", team_id="", type=channel_type)

    async def get_thread(self, post_id):
        return {"order": ["root-1"], "posts": {"root-1": {"id": "root-1", "edit_at": 7}}}

    async def get_channel_posts(self, channel_id, **kwargs):
        return {"order": ["p"], "posts": {"p": {"id": "p", "create_at": 500}}}

    monkeypatch.setattr(mm_module.MattermostClient, "get_channel", get_channel)
    monkeypatch.setattr(mm_module.MattermostClient, "get_thread", get_thread)
    monkeypatch.setattr(mm_module.MattermostClient, "get_channel_posts", get_channel_posts)
    r = await client.post(
        f"/api/cards/{card.id}/scheduled-posts",
        json={
            "content": "x",
            "scheduled_at": _future_iso(3600),
            "abort_on_thread_change": True,
            "destination": destination,
        },
    )
    assert r.status_code == 201, r.text
    op = await session.get(OutgoingPost, r.json()["id"])
    return op.thread_baseline


@pytest.mark.parametrize(
    ("destination", "channel_type", "thread", "conversation"),
    [
        ("thread", "O", True, False),
        ("thread", "D", True, True),
        ("channel", "G", False, True),
        ("channel", "P", False, False),
        # The channel cannot be looked up: the thread is still worth watching.
        ("thread", None, True, False),
    ],
)
async def test_a_card_reply_watches_its_thread_and_a_direct_conversation(
    logged_in_client: AsyncClient,
    session,
    user_id,
    monkeypatch,
    destination,
    channel_type,
    thread,
    conversation,
):
    baseline = (
        await _schedule_on_card(
            logged_in_client,
            session,
            user_id,
            monkeypatch,
            destination=destination,
            channel_type=channel_type,
        )
        or {}
    )
    assert (baseline.get("root_edit_at_ms") == 7) is thread
    expected = {"channel_id": "chan-1", "since_ms": 500} if conversation else None
    assert baseline.get("conversation") == expected


async def test_send_now_outranks_the_conversation_guard(
    logged_in_client: AsyncClient, session, user_id
):
    card = await _seed_card(session, user_id)
    op = OutgoingPost(
        card_id=card.id,
        user_id=card.user_id,
        state=OutgoingState.SCHEDULED,
        content="x",
        scheduled_at=datetime.now(UTC) + timedelta(hours=1),
        abort_on_thread_change=True,
        thread_baseline={"root_post_id": "root-1"},
    )
    session.add(op)
    await session.commit()

    r = await logged_in_client.post(f"/api/scheduled-posts/{op.id}/send-now")

    assert r.json()["abort_on_thread_change"] is False
    await session.refresh(op)
    assert op.thread_baseline is None


async def _guarded_post(
    session, user_id, *, on_card, token=None, base_url="https://mm.example/api/v4", **over
) -> OutgoingPost:
    from waggle.crypto import encrypt_token
    from waggle.models import ConnectedAccount

    account = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url=base_url,
        token_encrypted=token or encrypt_token("t", get_settings().secret_key.get_secret_value()),
        status="ok",
        meta={"user_id": "u1"},
    )
    session.add(account)
    await session.flush()
    where: dict = {"channel_id": "chan-1", "channel_type": "D", "root_id": "root-1"}
    if on_card:
        card = await _seed_card(session, user_id)
        card.account_id = account.id
        card.thread_root_id = "root-1"
        card.source_data = {"channel_id": "chan-1"}
        where = {"card_id": card.id}
    values = {
        "state": OutgoingState.SCHEDULED,
        "abort_on_thread_change": True,
        "thread_baseline": _OLD_BASELINE,
        **where,
        **over,
    }
    op = OutgoingPost(
        user_id=user_id,
        account_id=account.id,
        content="x",
        scheduled_at=datetime.now(UTC) + timedelta(hours=1),
        **values,
    )
    session.add(op)
    await session.commit()
    return op


_OLD_BASELINE = {
    "root_post_id": "root-1",
    "root_update_at_ms": 1,
    "reply_ids": [],
    "reply_update_at_ms": [],
    "conversation": {"channel_id": "chan-1", "since_ms": 1},
}


def _stub_conversation(monkeypatch, *, thread_fails=False):
    from waggle.integrations.mattermost import MattermostClient, MMChannel

    async def get_channel(self, channel_id, ttl=3600.0):
        return MMChannel(id=channel_id, name="", display_name="", team_id="", type="D")

    async def get_thread(self, post_id):
        if thread_fails:
            raise RuntimeError("weg")
        reply = {"id": "r-new", "root_id": "root-1"}
        return {"order": ["root-1", "r-new"], "posts": {"root-1": {"id": "root-1"}, "r-new": reply}}

    async def get_channel_posts(self, channel_id, **kwargs):
        return {"order": ["r-new"], "posts": {"r-new": {"create_at": 900}}}

    monkeypatch.setattr(MattermostClient, "get_channel", get_channel)
    monkeypatch.setattr(MattermostClient, "get_thread", get_thread)
    monkeypatch.setattr(MattermostClient, "get_channel_posts", get_channel_posts)


@pytest.mark.parametrize("on_card", [True, False])
async def test_an_edit_takes_the_conversation_as_read(
    logged_in_client: AsyncClient, session, user_id, monkeypatch, on_card
):
    op = await _guarded_post(session, user_id, on_card=on_card)
    _stub_conversation(monkeypatch)

    r = await logged_in_client.patch(f"/api/scheduled-posts/{op.id}", json={"content": "nieuw"})

    assert r.status_code == 200, r.text
    await session.refresh(op)
    assert op.thread_baseline["reply_ids"] == ["r-new"]
    assert op.thread_baseline["conversation"]["since_ms"] == 900


async def test_an_edit_keeps_the_part_of_the_guard_it_cannot_refresh(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    op = await _guarded_post(session, user_id, on_card=False)
    _stub_conversation(monkeypatch, thread_fails=True)

    await logged_in_client.patch(f"/api/scheduled-posts/{op.id}", json={"content": "nieuw"})

    await session.refresh(op)
    assert op.thread_baseline == {
        **_OLD_BASELINE,
        "conversation": {"channel_id": "chan-1", "since_ms": 900},
    }


@pytest.mark.parametrize(
    ("over", "body"),
    [
        ({}, {"sequence": 3}),
        ({}, {"content": "nieuw", "abort_on_thread_change": False}),
        ({"abort_on_thread_change": False}, {"content": "nieuw"}),
        ({"account_id": None}, {"content": "nieuw"}),
        ({"token": b"onleesbaar"}, {"content": "nieuw"}),
        ({"base_url": "https://127.0.0.1/api/v4"}, {"content": "nieuw"}),
    ],
    ids=[
        "reordered",
        "switched-off",
        "never-on",
        "no-account",
        "unreadable-token",
        "private-address",
    ],
)
async def test_an_edit_without_a_new_look_keeps_the_old_baseline(
    logged_in_client: AsyncClient, session, user_id, monkeypatch, over, body
):
    no_account = "account_id" in over
    op = await _guarded_post(
        session, user_id, on_card=no_account, **{k: v for k, v in over.items() if k != "account_id"}
    )
    if no_account:
        op.account_id = None
        await session.commit()
    _stub_conversation(monkeypatch)

    r = await logged_in_client.patch(f"/api/scheduled-posts/{op.id}", json=body)

    assert r.status_code == 200, r.text
    await session.refresh(op)
    assert op.thread_baseline == _OLD_BASELINE
