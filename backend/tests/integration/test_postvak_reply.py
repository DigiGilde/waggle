"""Integration tests for replying to an unread Mattermost message.

Replying from the Postvak posts into the thread of the message it answers and
leaves no card behind: the thread root travels on the outgoing row, not on a
card born completed. So these tests assert on the cards table (which must stay
empty) and on the outgoing record (which must carry the root), not on a
response field that could be right while the database is wrong.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import select

from waggle.config import get_settings
from waggle.crypto import encrypt_token
from waggle.integrations.mattermost import (
    MattermostTokenInvalidError,
    MMChannelBrief,
    MMChannelMembership,
    MMPost,
    MMTeam,
    MMUser,
)
from waggle.models import Card, ConnectedAccount, OutgoingPost
from waggle.models.outgoing_post import OutgoingState
from waggle.services import mm_targets_service


def _id(prefix: str) -> str:
    """A 26-char lowercase-alphanumeric id, the shape MM uses."""
    return (prefix + "0" * 26)[:26]


ME = _id("me")
OTHER = _id("other")
TEAM = _id("team")
C_OPEN = _id("copen")
C_DM = _id("cdm")
C_NOMEMBER = _id("cnomem")
P_ROOT = _id("proot")
P_REPLY = _id("preply")
P_FOREIGN = _id("pforeign")
P_NEW = _id("pnew")


@pytest.fixture(autouse=True)
def _isolated_data_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("WAGGLE_DATA_DIR", str(tmp_path))
    get_settings.cache_clear()
    mm_targets_service._cache.clear()
    yield
    get_settings.cache_clear()
    mm_targets_service._cache.clear()


async def _seed_account(session, user_id) -> ConnectedAccount:
    secret = get_settings().secret_key.get_secret_value()
    account = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url="https://mm.example/api/v4",
        token_encrypted=encrypt_token("valid-mm-token", secret),
        meta={"user_id": ME},
        status="ok",
    )
    session.add(account)
    await session.commit()
    return account


class FakeMM:
    """Records every Mattermost call the router makes, and answers it."""

    def __init__(self) -> None:
        self.calls: list[str] = []
        self.created: list[dict[str, Any]] = []
        self.memberships = [
            MMChannelMembership(
                channel_id=cid,
                msg_count=0,
                msg_count_root=0,
                mention_count=0,
                mention_count_root=0,
                last_viewed_at_ms=1_000,
                muted=False,
            )
            for cid in (C_OPEN, C_DM)
        ]
        self.lookup_error: Exception | None = None
        self.create_error: Exception | None = None
        self.thread_error: Exception | None = None
        self.thread: dict[str, Any] = {
            "order": [P_ROOT, P_REPLY],
            "posts": {
                P_ROOT: {"id": P_ROOT, "root_id": "", "update_at": 100},
                P_REPLY: {"id": P_REPLY, "root_id": P_ROOT, "update_at": 200},
            },
        }

    def called(self, name: str) -> bool:
        return name in self.calls

    def install(self, monkeypatch) -> None:
        from waggle.integrations import mattermost as mm

        fake = self

        def record(name):
            def wrapper(fn):
                async def inner(self, *args, **kwargs):
                    fake.calls.append(name)
                    return await fn(*args, **kwargs)

                return inner

            return wrapper

        @record("verify_token")
        async def verify_token():
            return MMUser(id=ME, username="me", display_name="Me")

        @record("list_my_channel_memberships")
        async def list_my_channel_memberships():
            if fake.lookup_error:
                raise fake.lookup_error
            return fake.memberships

        @record("list_my_teams")
        async def list_my_teams(ttl: float = 300.0):
            return [MMTeam(id=TEAM, name="team-slug", display_name="Ontwikkelteam")]

        @record("list_my_channels")
        async def list_my_channels():
            return [
                MMChannelBrief(
                    id=C_OPEN,
                    type="O",
                    display_name="Ontwikkeling",
                    name="ontwikkeling",
                    team_id=TEAM,
                ),
                MMChannelBrief(
                    id=C_DM, type="D", display_name="", name=f"{ME}__{OTHER}", team_id=""
                ),
            ]

        @record("list_my_channel_members")
        async def list_my_channel_members():
            return {C_OPEN: 1_000, C_DM: 900}

        @record("get_users_by_ids")
        async def get_users_by_ids(user_ids: list[str]):
            return {OTHER: {"username": "noor", "first_name": "Noor", "last_name": "de Vries"}}

        @record("get_post")
        async def get_post(post_id: str) -> dict[str, Any]:
            if fake.lookup_error:
                raise fake.lookup_error
            if post_id == P_FOREIGN:
                return {"id": P_FOREIGN, "channel_id": _id("cother"), "root_id": ""}
            if post_id == P_REPLY:
                return {"id": P_REPLY, "channel_id": C_OPEN, "root_id": P_ROOT}
            return {"id": post_id, "channel_id": C_OPEN, "root_id": ""}

        @record("get_thread")
        async def get_thread(post_id: str) -> dict[str, Any]:
            if fake.thread_error:
                raise fake.thread_error
            return fake.thread

        @record("create_post")
        async def create_post(
            *, channel_id, message, root_id=None, file_ids=None, pending_post_id=None
        ) -> MMPost:
            if fake.create_error:
                raise fake.create_error
            fake.created.append(
                {
                    "channel_id": channel_id,
                    "message": message,
                    "root_id": root_id,
                    "file_ids": file_ids,
                    "pending_post_id": pending_post_id,
                }
            )
            return MMPost(
                id=P_NEW,
                channel_id=channel_id,
                user_id=ME,
                message=message,
                create_at_ms=1_700_000_000_000,
                root_id=root_id or "",
            )

        for name, fn in [
            ("verify_token", verify_token),
            ("list_my_channel_memberships", list_my_channel_memberships),
            ("list_my_teams", list_my_teams),
            ("list_my_channels", list_my_channels),
            ("list_my_channel_members", list_my_channel_members),
            ("get_users_by_ids", get_users_by_ids),
            ("get_post", get_post),
            ("get_thread", get_thread),
            ("create_post", create_post),
        ]:
            monkeypatch.setattr(mm.MattermostClient, name, fn)


@pytest.fixture
def mm(monkeypatch) -> FakeMM:
    fake = FakeMM()
    fake.install(monkeypatch)
    return fake


def _body(account_id: uuid.UUID, **over: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "account_id": str(account_id),
        "channel_id": C_OPEN,
        "post_id": P_ROOT,
        "message": "goed idee",
    }
    body.update(over)
    return body


def _scheduled_body(account_id: uuid.UUID, **over: Any) -> dict[str, Any]:
    body = _body(account_id)
    body["scheduled_at"] = (datetime.now(UTC) + timedelta(hours=2)).isoformat()
    body.update(over)
    return body


async def _cards(session, user_id) -> list[Card]:
    rows = await session.execute(select(Card).where(Card.user_id == user_id))
    return list(rows.scalars().all())


async def _outgoing(session, user_id) -> list[OutgoingPost]:
    rows = await session.execute(select(OutgoingPost).where(OutgoingPost.user_id == user_id))
    return list(rows.scalars().all())


# ------------------------------------------------------------- happy path ----


async def test_replying_posts_into_the_thread_and_creates_no_card(
    logged_in_client, session, user_id, mm
):
    """The reply is threaded under the root of the message it answers, and the
    cards table is untouched - the point of the whole change."""
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post("/api/mm/reply", json=_body(acct.id, post_id=P_REPLY))

    assert r.status_code == 201, r.text
    assert r.json()["root_id"] == P_ROOT
    assert mm.created == [
        {
            "channel_id": C_OPEN,
            "message": "goed idee",
            "root_id": P_ROOT,
            "file_ids": [],
            "pending_post_id": None,
        }
    ]
    assert await _cards(session, user_id) == []


async def test_replying_to_a_root_post_threads_under_that_post(
    logged_in_client, session, user_id, mm
):
    """A post that is not itself a reply is its own thread root."""
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post("/api/mm/reply", json=_body(acct.id))

    assert r.status_code == 201, r.text
    assert r.json()["root_id"] == P_ROOT
    assert mm.created[0]["root_id"] == P_ROOT


async def test_the_idempotency_key_travels_on_as_the_pending_post_id(
    logged_in_client, session, user_id, mm
):
    """Mattermost dedupes `create_post` on `pending_post_id` for 30 seconds, so
    this is the only thing between a lost response and a doubled reply."""
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post(
        "/api/mm/reply", json=_body(acct.id, idempotency_key="reply-key-1")
    )

    assert r.status_code == 201, r.text
    assert mm.created[0]["pending_post_id"] == "reply-key-1"
    rows = await _outgoing(session, user_id)
    assert rows[0].idempotency_key == "reply-key-1"


async def test_the_reply_is_recorded_in_the_outgoing_record(logged_in_client, session, user_id, mm):
    """It moved out of Voltooid, so it has to land somewhere: a sent outgoing
    row, with the root that makes it readable as a reply."""
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post("/api/mm/reply", json=_body(acct.id, post_id=P_REPLY))
    assert r.status_code == 201, r.text

    rows = await _outgoing(session, user_id)
    assert len(rows) == 1
    row = rows[0]
    assert row.card_id is None
    assert row.state == OutgoingState.SENT
    assert row.root_id == P_ROOT
    assert row.channel_id == C_OPEN
    assert row.sent_post_id == P_NEW
    assert row.sent_at is not None
    assert row.content == "goed idee"
    assert row.channel_display_name == "Ontwikkeling"

    listed = await logged_in_client.get("/api/scheduled-posts?state=everything")
    assert listed.status_code == 200
    items = listed.json()["items"]
    assert [i["root_id"] for i in items] == [P_ROOT]
    assert items[0]["channel_display_name"] == "Ontwikkeling"
    assert items[0]["state"] == "sent"


async def test_replying_in_a_direct_message_names_the_person(
    logged_in_client, session, user_id, mm, monkeypatch
):
    """A DM channel's own name is `idA__idB`; the record must not show that."""
    acct = await _seed_account(session, user_id)

    from waggle.integrations import mattermost as mmod

    async def dm_post(self, post_id: str) -> dict[str, Any]:
        return {"id": post_id, "channel_id": C_DM, "root_id": ""}

    monkeypatch.setattr(mmod.MattermostClient, "get_post", dm_post)

    r = await logged_in_client.post(
        "/api/mm/reply", json=_body(acct.id, channel_id=C_DM, post_id=P_ROOT)
    )

    assert r.status_code == 201, r.text
    rows = await _outgoing(session, user_id)
    assert rows[0].channel_display_name == "Noor de Vries"


# ------------------------------------------------------------- protections ---


async def test_a_channel_you_are_not_in_is_not_found_without_a_lookup(
    logged_in_client, session, user_id, mm
):
    """404, never 403 - and the post is never fetched, because the channel and
    team name caches are process-wide and would leak a name anyway."""
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post("/api/mm/reply", json=_body(acct.id, channel_id=C_NOMEMBER))

    assert r.status_code == 404
    assert not mm.called("get_post")
    assert not mm.called("create_post")
    assert await _outgoing(session, user_id) == []


async def test_a_channel_you_are_not_in_is_not_found_when_scheduling(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post(
        "/api/mm/reply/scheduled", json=_scheduled_body(acct.id, channel_id=C_NOMEMBER)
    )

    assert r.status_code == 404
    assert not mm.called("get_post")
    assert await _outgoing(session, user_id) == []


async def test_a_post_from_another_channel_is_refused(logged_in_client, session, user_id, mm):
    """Otherwise a caller threads into a channel it named but the post is not in."""
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post("/api/mm/reply", json=_body(acct.id, post_id=P_FOREIGN))

    assert r.status_code == 400
    assert not mm.called("create_post")


async def test_an_account_that_is_not_yours_is_not_found(logged_in_client, session, user_id, mm):
    r = await logged_in_client.post("/api/mm/reply", json=_body(uuid.uuid4()))

    assert r.status_code == 404
    assert not mm.called("get_post")


async def test_an_id_that_is_not_a_mattermost_id_is_rejected(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post("/api/mm/reply", json=_body(acct.id, post_id="nope"))

    assert r.status_code == 422
    assert not mm.called("get_post")


async def test_an_expired_token_asks_for_a_reconnect(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)
    mm.lookup_error = MattermostTokenInvalidError("expired")

    r = await logged_in_client.post("/api/mm/reply", json=_body(acct.id))

    assert r.status_code == 401


async def test_an_empty_reply_is_refused(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post("/api/mm/reply", json=_body(acct.id, message="   "))

    assert r.status_code == 400
    assert not mm.called("create_post")


# ------------------------------------------------------------- scheduling ----


async def test_scheduling_a_reply_stores_the_thread_root(logged_in_client, session, user_id, mm):
    """Hours later there is no card to resolve a root from, so the row keeps it."""
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post(
        "/api/mm/reply/scheduled", json=_scheduled_body(acct.id, post_id=P_REPLY)
    )

    assert r.status_code == 201, r.text
    assert r.json()["root_id"] == P_ROOT
    assert not mm.called("create_post")

    rows = await _outgoing(session, user_id)
    assert len(rows) == 1
    assert rows[0].card_id is None
    assert rows[0].root_id == P_ROOT
    assert rows[0].state == OutgoingState.SCHEDULED
    assert rows[0].channel_id == C_OPEN
    assert await _cards(session, user_id) == []


async def test_a_scheduled_reply_snapshots_the_thread_it_will_be_cancelled_on(
    logged_in_client, session, user_id, mm
):
    """The root the reply is stored against is the anchor a card would be: the
    baseline is taken from that thread, so the runner has something to compare."""
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post(
        "/api/mm/reply/scheduled",
        json=_scheduled_body(acct.id, abort_on_thread_change=True),
    )

    assert r.status_code == 201, r.text
    assert r.json()["abort_on_thread_change"] is True
    rows = await _outgoing(session, user_id)
    assert rows[0].abort_on_thread_change is True
    assert rows[0].thread_baseline == {
        "root_post_id": P_ROOT,
        "root_update_at_ms": 100,
        "root_edit_at_ms": 0,
        "reply_ids": [P_REPLY],
        "reply_update_at_ms": [200],
        "reply_edit_at_ms": [0],
    }


async def test_without_the_flag_no_thread_is_fetched(logged_in_client, session, user_id, mm):
    """A baseline nobody compares is a needless MM round-trip on every schedule."""
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post("/api/mm/reply/scheduled", json=_scheduled_body(acct.id))

    assert r.status_code == 201, r.text
    assert not mm.called("get_thread")
    rows = await _outgoing(session, user_id)
    assert rows[0].abort_on_thread_change is False
    assert rows[0].thread_baseline is None


async def test_a_failing_snapshot_still_schedules(logged_in_client, session, user_id, mm):
    """Same best-effort rule as the card path: losing the guard beats losing the
    scheduled reply. Without a baseline the runner sends rather than cancels."""
    acct = await _seed_account(session, user_id)
    mm.thread_error = MattermostTokenInvalidError("token dood")

    r = await logged_in_client.post(
        "/api/mm/reply/scheduled",
        json=_scheduled_body(acct.id, abort_on_thread_change=True),
    )

    assert r.status_code == 201, r.text
    rows = await _outgoing(session, user_id)
    assert rows[0].state == OutgoingState.SCHEDULED
    assert rows[0].thread_baseline is None


async def test_the_immediate_reply_still_refuses_the_flag(logged_in_client, session, user_id, mm):
    """Nothing to abort on when the reply goes out now."""
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post(
        "/api/mm/reply", json=_body(acct.id, abort_on_thread_change=True)
    )

    assert r.status_code == 422


async def test_scheduling_in_the_past_is_refused(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)
    past = (datetime.now(UTC) - timedelta(hours=1)).isoformat()

    r = await logged_in_client.post(
        "/api/mm/reply/scheduled", json=_scheduled_body(acct.id, scheduled_at=past)
    )

    assert r.status_code == 400
    assert await _outgoing(session, user_id) == []


# ------------------------------------------------------------- attachments ---


async def test_a_reply_with_an_attachment_uploads_it_and_records_the_names(
    logged_in_client, session, user_id, mm, monkeypatch
):
    """The bytes go to Mattermost at send time; the record keeps the names, and
    the local copy is released the moment nothing live holds it."""
    from unittest.mock import AsyncMock

    from waggle.integrations.mattermost import MattermostClient, MMFileUploaded
    from waggle.models.audit_event import AuditEvent
    from waggle.services import outgoing_files

    acct = await _seed_account(session, user_id)
    stored = outgoing_files.store_upload(
        user_id=user_id, filename="a.txt", content=b"hello", mime="text/plain"
    )
    upload = AsyncMock(
        return_value=MMFileUploaded(id="mm-file-1", name="a.txt", mime_type="text/plain", size=5)
    )
    monkeypatch.setattr(MattermostClient, "upload_file", upload, raising=True)

    r = await logged_in_client.post("/api/mm/reply", json=_body(acct.id, file_refs=[stored.ref]))

    assert r.status_code == 201, r.text
    upload.assert_awaited_once()
    # The uploaded id has to reach create_post: a post that names no file id
    # carries no attachment, however complete the local record looks.
    assert mm.created[0]["file_ids"] == ["mm-file-1"]
    rows = await _outgoing(session, user_id)
    assert [f["name"] for f in rows[0].files] == ["a.txt"]

    events = (
        (
            await session.execute(
                select(AuditEvent).where(AuditEvent.event_type == "outgoing_attachment_sent")
            )
        )
        .scalars()
        .all()
    )
    assert events[0].detail_json["mode"] == "postvak_reply"

    with pytest.raises(outgoing_files.FileNotFoundLocalError):
        outgoing_files.stat_ref(stored.ref, user_id)


async def test_a_ref_that_is_not_yours_is_refused(logged_in_client, session, user_id, mm):
    from waggle.services import outgoing_files

    acct = await _seed_account(session, user_id)
    stored = outgoing_files.store_upload(
        user_id="someone-else", filename="x.txt", content=b"x", mime="text/plain"
    )

    r = await logged_in_client.post("/api/mm/reply", json=_body(acct.id, file_refs=[stored.ref]))

    assert r.status_code == 400
    assert "Deze bijlage is niet gevonden" in r.json()["detail"]
    assert not mm.called("create_post")


async def test_a_ref_that_is_not_yours_is_refused_when_scheduling(
    logged_in_client, session, user_id, mm
):
    from waggle.services import outgoing_files

    acct = await _seed_account(session, user_id)
    stored = outgoing_files.store_upload(
        user_id="someone-else", filename="x.txt", content=b"x", mime="text/plain"
    )

    r = await logged_in_client.post(
        "/api/mm/reply/scheduled", json=_scheduled_body(acct.id, file_refs=[stored.ref])
    )

    assert r.status_code == 400
    assert await _outgoing(session, user_id) == []


async def test_a_ref_whose_bytes_vanished_is_a_400_not_a_500(
    logged_in_client, session, user_id, mm
):
    from pathlib import Path

    from waggle.services import outgoing_files

    acct = await _seed_account(session, user_id)
    stored = outgoing_files.store_upload(
        user_id=user_id, filename="a.txt", content=b"hi", mime="text/plain"
    )
    # Keep the sidecar so ownership still validates: the failure must surface at
    # upload time, not at request parsing.
    (Path(get_settings().data_dir) / "outgoing-files" / stored.ref / "a.txt").unlink()

    r = await logged_in_client.post("/api/mm/reply", json=_body(acct.id, file_refs=[stored.ref]))

    assert r.status_code == 400
    assert "niet meer op de server" in r.json()["detail"]


# ------------------------------------------------------- mattermost errors ---


async def test_a_mattermost_refusal_comes_back_as_itself(logged_in_client, session, user_id, mm):
    from waggle.integrations.mattermost import MattermostError

    acct = await _seed_account(session, user_id)
    mm.create_error = MattermostError("too large", status_code=413)

    r = await logged_in_client.post("/api/mm/reply", json=_body(acct.id))

    assert r.status_code == 413
    assert await _outgoing(session, user_id) == []


async def test_an_unreachable_mattermost_is_a_502(logged_in_client, session, user_id, mm):
    from waggle.integrations.mattermost import MattermostError

    acct = await _seed_account(session, user_id)
    mm.create_error = MattermostError("boom")

    r = await logged_in_client.post("/api/mm/reply", json=_body(acct.id))

    assert r.status_code == 502


async def test_a_message_mattermost_rejects_outright_is_a_400(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    mm.create_error = ValueError("bericht te lang")

    r = await logged_in_client.post("/api/mm/reply", json=_body(acct.id))

    assert r.status_code == 400


async def test_a_token_that_expires_while_fetching_the_post_asks_for_a_reconnect(
    logged_in_client, session, user_id, mm, monkeypatch
):
    """The membership call passed, so this is the second chance for the token to
    turn out dead - it must not read as a 502."""
    from waggle.integrations import mattermost as mmod

    acct = await _seed_account(session, user_id)

    async def dead(self, post_id: str):
        raise MattermostTokenInvalidError("expired")

    monkeypatch.setattr(mmod.MattermostClient, "get_post", dead)

    r = await logged_in_client.post("/api/mm/reply", json=_body(acct.id))

    assert r.status_code == 401


async def test_a_mattermost_failure_while_fetching_the_post_is_mapped(
    logged_in_client, session, user_id, mm, monkeypatch
):
    from waggle.integrations import mattermost as mmod
    from waggle.integrations.mattermost import MattermostError

    acct = await _seed_account(session, user_id)

    async def broken(self, post_id: str):
        raise MattermostError("gone", status_code=404)

    monkeypatch.setattr(mmod.MattermostClient, "get_post", broken)

    r = await logged_in_client.post("/api/mm/reply", json=_body(acct.id))

    assert r.status_code == 404


async def test_a_token_that_expires_while_sending_asks_for_a_reconnect(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    mm.create_error = MattermostTokenInvalidError("expired")

    r = await logged_in_client.post("/api/mm/reply", json=_body(acct.id))

    assert r.status_code == 401


async def test_read_only_mode_refuses_to_reply(logged_in_client, session, user_id, mm, monkeypatch):
    acct = await _seed_account(session, user_id)
    monkeypatch.setenv("WAGGLE_DRY_RUN", "1")
    get_settings.cache_clear()

    r = await logged_in_client.post("/api/mm/reply", json=_body(acct.id))

    assert r.status_code == 503
    assert not mm.called("create_post")
