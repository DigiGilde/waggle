"""Integration tests for the new-message write endpoints:
GET/PUT/DELETE /api/new-message-draft, POST /api/scheduled-posts (new-message),
POST /api/messages. Target validation/DM resolution is unit-tested in
test_mm_targets_service.py and patched here so these stay about endpoint wiring.
"""

from __future__ import annotations

import os
import uuid
from datetime import UTC, datetime, timedelta

import pytest

from waggle.config import get_settings
from waggle.crypto import encrypt_token
from waggle.integrations.mattermost import (
    MattermostClient,
    MattermostError,
    MattermostTokenInvalidError,
    MMPost,
)
from waggle.models import ConnectedAccount, OutgoingPost
from waggle.services import mm_targets_service
from waggle.services import outgoing_post_service as ops
from waggle.services.mm_targets_service import ResolvedTarget, TargetValidationError


async def _seed_account(session, user_id: uuid.UUID) -> str:
    secret = os.environ["WAGGLE_SECRET_KEY"]
    acct = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url="https://chat.example.com",
        token_encrypted=encrypt_token("placeholder-token-12345", secret),
        status="ok",
        meta={},
    )
    session.add(acct)
    await session.flush()
    return str(acct.id)


def _future_iso() -> str:
    return (datetime.now(UTC) + timedelta(hours=1)).isoformat()


def _resolved(account_id: str, channel_id: str = "c-26chars", ctype: str = "O") -> ResolvedTarget:
    return ResolvedTarget(
        account_id=account_id,
        channel_id=channel_id,
        channel_type=ctype,
        channel_display_name="Town Square",
        team_display_name="Dev",
    )


# --- new-message-draft CRUD -------------------------------------------------


async def test_new_message_draft_crud_roundtrip_by_id(logged_in_client, session, user_id) -> None:
    acct = await _seed_account(session, user_id)

    # POST creates + round-trips content, account_id and a channel target.
    r = await logged_in_client.post(
        "/api/new-message-draft",
        json={
            "content": "concept",
            "account_id": acct,
            "channel_id": "c1",
            "channel_type": "O",
            "channel_display_name": "Town Square",
            "team_display_name": "Dev",
        },
    )
    assert r.status_code == 201
    body = r.json()
    draft_id = body["id"]
    assert (body["content"], body["account_id"], body["channel_id"]) == ("concept", acct, "c1")

    # GET /{id} round-trips the stored target.
    got = await logged_in_client.get(f"/api/new-message-draft/{draft_id}")
    assert got.status_code == 200
    assert got.json()["channel_display_name"] == "Town Square"

    # PUT /{id} updates the content.
    upd = await logged_in_client.put(
        f"/api/new-message-draft/{draft_id}",
        json={"content": "bijgewerkt", "account_id": acct},
    )
    assert upd.status_code == 200
    assert upd.json()["content"] == "bijgewerkt"

    # DELETE /{id} removes it; a follow-up GET is a 404.
    assert (await logged_in_client.delete(f"/api/new-message-draft/{draft_id}")).status_code == 204
    assert (await logged_in_client.get(f"/api/new-message-draft/{draft_id}")).status_code == 404

    # PUT against an unknown id is a 404.
    unknown = await logged_in_client.put(
        f"/api/new-message-draft/{uuid.uuid4()}", json={"content": "x"}
    )
    assert unknown.status_code == 404


async def test_new_message_draft_post_unknown_account_400(logged_in_client) -> None:
    r = await logged_in_client.post(
        "/api/new-message-draft", json={"content": "x", "account_id": str(uuid.uuid4())}
    )
    assert r.status_code == 400
    assert r.json()["detail"] == "Dit account is niet gevonden."


async def test_new_message_draft_post_missing_file_ref_400(logged_in_client) -> None:
    r = await logged_in_client.post(
        "/api/new-message-draft", json={"content": "x", "file_refs": ["does-not-exist"]}
    )
    assert r.status_code == 400


async def test_new_message_draft_put_missing_file_ref_400(logged_in_client) -> None:
    created = await logged_in_client.post("/api/new-message-draft", json={"content": "x"})
    draft_id = created.json()["id"]
    r = await logged_in_client.put(
        f"/api/new-message-draft/{draft_id}",
        json={"content": "x", "file_refs": ["does-not-exist"]},
    )
    assert r.status_code == 400


async def test_new_message_draft_post_rejects_card_flags_422(logged_in_client) -> None:
    r = await logged_in_client.post(
        "/api/new-message-draft", json={"content": "x", "mark_card_done_on_send": True}
    )
    assert r.status_code == 422


async def test_new_message_draft_post_rejects_invalid_channel_type_422(logged_in_client) -> None:
    """channel_type is O|P|D|G (ChannelType); anything else is a 422, not a stored
    value that later trips the outgoing_posts CHECK constraint with a 500."""
    r = await logged_in_client.post(
        "/api/new-message-draft",
        json={"content": "hi", "channel_id": "c" * 26, "channel_type": "Z"},
    )
    assert r.status_code == 422


# --- POST /api/scheduled-posts (new-message) ----------------------------------


async def test_new_message_scheduled_creates_and_keeps_draft(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_account(session, user_id)
    # Seed a draft; scheduling no longer consumes it (the composer deletes it by id).
    created = await logged_in_client.post(
        "/api/new-message-draft", json={"content": "d", "account_id": acct}
    )
    draft_id = created.json()["id"]

    async def fake_resolve(client, uid, account_id, *, channel_id, dm_user_id, dry_run=False):
        return _resolved(account_id)

    monkeypatch.setattr(mm_targets_service, "resolve_target", fake_resolve)
    r = await logged_in_client.post(
        "/api/scheduled-posts",
        json={
            "account_id": acct,
            "content": "hallo",
            "scheduled_at": _future_iso(),
            "channel_id": "c-26chars",
        },
    )
    assert r.status_code == 201
    body = r.json()
    assert (body["card_id"], body["channel_id"], body["state"]) == (None, "c-26chars", "scheduled")
    # account_id is serialized so "Zet terug naar concept" can restore the server choice.
    assert body["account_id"] == acct
    # The new-message draft is left in place; the schedule endpoint no longer deletes it.
    assert (await logged_in_client.get(f"/api/new-message-draft/{draft_id}")).status_code == 200


async def test_new_message_scheduled_exactly_one_target(logged_in_client, session, user_id) -> None:
    acct = await _seed_account(session, user_id)
    base = {"account_id": acct, "content": "x", "scheduled_at": _future_iso()}
    both = await logged_in_client.post(
        "/api/scheduled-posts", json={**base, "channel_id": "c1", "dm_user_id": "u1"}
    )
    assert both.status_code == 400
    neither = await logged_in_client.post("/api/scheduled-posts", json=base)
    assert neither.status_code == 400


async def test_new_message_scheduled_empty_content_no_files_400(
    logged_in_client, session, user_id
) -> None:
    acct = await _seed_account(session, user_id)
    r = await logged_in_client.post(
        "/api/scheduled-posts",
        json={
            "account_id": acct,
            "content": "   ",
            "scheduled_at": _future_iso(),
            "channel_id": "c1",
        },
    )
    assert r.status_code == 400


async def test_new_message_scheduled_unknown_account_404(logged_in_client) -> None:
    r = await logged_in_client.post(
        "/api/scheduled-posts",
        json={
            "account_id": str(uuid.uuid4()),
            "content": "x",
            "scheduled_at": _future_iso(),
            "channel_id": "c1",
        },
    )
    assert r.status_code == 404


async def test_new_message_scheduled_target_validation_400(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_account(session, user_id)

    async def bad_resolve(*a, **k):
        raise TargetValidationError("dit kanaal staat niet in je Mattermost-kanalen")

    monkeypatch.setattr(mm_targets_service, "resolve_target", bad_resolve)
    r = await logged_in_client.post(
        "/api/scheduled-posts",
        json={
            "account_id": acct,
            "content": "x",
            "scheduled_at": _future_iso(),
            "channel_id": "c1",
        },
    )
    assert r.status_code == 400
    assert "kanalen" in r.json()["detail"]


async def test_new_message_scheduled_rejects_card_flags_422(
    logged_in_client, session, user_id
) -> None:
    acct = await _seed_account(session, user_id)
    r = await logged_in_client.post(
        "/api/scheduled-posts",
        json={
            "account_id": acct,
            "content": "x",
            "scheduled_at": _future_iso(),
            "channel_id": "c1",
            "mark_card_done_on_send": True,
        },
    )
    assert r.status_code == 422


async def _schedule_held(client, session, user_id, monkeypatch, *, ctype, posts):
    acct = await _seed_account(session, user_id)

    async def fake_resolve(mm, uid, account_id, *, channel_id, dm_user_id, dry_run=False):
        return _resolved(account_id, ctype=ctype)

    async def fake_posts(self, channel_id, **kwargs):
        assert kwargs == {"per_page": 1, "collapsed_threads": False}
        if isinstance(posts, Exception):
            raise posts
        return {"order": list(posts), "posts": posts}

    monkeypatch.setattr(mm_targets_service, "resolve_target", fake_resolve)
    monkeypatch.setattr(MattermostClient, "get_channel_posts", fake_posts)
    r = await client.post(
        "/api/scheduled-posts",
        json={
            "account_id": acct,
            "content": "hallo",
            "scheduled_at": _future_iso(),
            "channel_id": "c-26chars",
            "abort_on_thread_change": True,
        },
    )
    assert r.status_code == 201, r.text
    return await session.get(OutgoingPost, uuid.UUID(r.json()["id"]))


@pytest.mark.parametrize("ctype", ["D", "G"])
async def test_a_scheduled_direct_message_remembers_the_newest_post(
    logged_in_client, session, user_id, monkeypatch, ctype
) -> None:
    op = await _schedule_held(
        logged_in_client,
        session,
        user_id,
        monkeypatch,
        ctype=ctype,
        posts={"p1": {"id": "p1", "create_at": 500}},
    )
    assert op.abort_on_thread_change is True
    assert op.thread_baseline == {"conversation": {"channel_id": "c-26chars", "since_ms": 500}}


async def test_an_empty_conversation_counts_from_the_start(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    op = await _schedule_held(logged_in_client, session, user_id, monkeypatch, ctype="D", posts={})
    assert op.thread_baseline["conversation"]["since_ms"] == 0


async def test_a_scheduled_channel_message_watches_nothing(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    op = await _schedule_held(
        logged_in_client,
        session,
        user_id,
        monkeypatch,
        ctype="O",
        posts={"p1": {"id": "p1", "create_at": 500}},
    )
    assert op.thread_baseline is None


async def test_an_unreadable_conversation_still_schedules(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    op = await _schedule_held(
        logged_in_client,
        session,
        user_id,
        monkeypatch,
        ctype="D",
        posts=MattermostTokenInvalidError("weg"),
    )
    assert op.state == "scheduled"
    assert op.thread_baseline is None


async def test_new_message_scheduled_dedupes_on_idempotency_key(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_account(session, user_id)

    async def fake_resolve(client, uid, account_id, *, channel_id, dm_user_id, dry_run=False):
        return _resolved(account_id)

    monkeypatch.setattr(mm_targets_service, "resolve_target", fake_resolve)
    payload = {
        "account_id": acct,
        "content": "hallo",
        "scheduled_at": _future_iso(),
        "channel_id": "c-26chars",
        "idempotency_key": "k-1",
    }
    first = await logged_in_client.post("/api/scheduled-posts", json=payload)
    second = await logged_in_client.post(
        "/api/scheduled-posts", json={**payload, "content": "other"}
    )
    assert first.status_code == 201
    assert second.status_code == 201
    assert first.json()["id"] == second.json()["id"]
    assert second.json()["content"] == "hallo"


# --- POST /api/messages -----------------------------------------------------


async def test_messages_dry_run_503(logged_in_client, session, user_id, monkeypatch) -> None:
    monkeypatch.setenv("WAGGLE_DRY_RUN", "1")
    get_settings.cache_clear()
    acct = await _seed_account(session, user_id)
    r = await logged_in_client.post(
        "/api/messages", json={"account_id": acct, "content": "hi", "channel_id": "c1"}
    )
    assert r.status_code == 503


async def test_messages_sends_and_returns_post(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_account(session, user_id)

    async def fake_resolve(client, uid, account_id, *, channel_id, dm_user_id, dry_run=False):
        return _resolved(account_id, channel_id="c-26chars")

    seen = {}

    async def fake_create_post(
        self, *, channel_id, message, root_id=None, file_ids=None, pending_post_id=None
    ):
        seen["pending_post_id"] = pending_post_id
        return MMPost(
            id="post-1",
            channel_id=channel_id,
            user_id="me",
            message=message,
            create_at_ms=1,
            root_id=None,
        )

    monkeypatch.setattr(mm_targets_service, "resolve_target", fake_resolve)
    monkeypatch.setattr("waggle.api.outgoing_posts.MattermostClient.create_post", fake_create_post)
    r = await logged_in_client.post(
        "/api/messages",
        json={
            "account_id": acct,
            "content": "hallo",
            "channel_id": "c-26chars",
            "pending_post_id": "ppid-1",
        },
    )
    assert r.status_code == 201
    assert r.json() == {"post_id": "post-1", "channel_id": "c-26chars"}
    # The client's pending_post_id is forwarded to Mattermost for retry-safety.
    assert seen["pending_post_id"] == "ppid-1"


async def test_messages_exactly_one_target_400(logged_in_client, session, user_id) -> None:
    acct = await _seed_account(session, user_id)
    r = await logged_in_client.post(
        "/api/messages",
        json={"account_id": acct, "content": "x", "channel_id": "c1", "dm_user_id": "u1"},
    )
    assert r.status_code == 400


async def test_messages_target_validation_400(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_account(session, user_id)

    async def bad_resolve(*a, **k):
        raise TargetValidationError("je kunt deze persoon geen bericht sturen (geen gedeeld team)")

    monkeypatch.setattr(mm_targets_service, "resolve_target", bad_resolve)
    r = await logged_in_client.post(
        "/api/messages", json={"account_id": acct, "content": "x", "dm_user_id": "u-26chars"}
    )
    assert r.status_code == 400


# --- shared error mapping + create_post/upload branches ---------------------


async def _patch_resolve(monkeypatch, acct: str, channel_id: str = "c-26chars") -> None:
    async def fake_resolve(
        client, uid, account_id, *, channel_id=channel_id, dm_user_id=None, dry_run=False
    ):
        return _resolved(account_id, channel_id=channel_id)

    monkeypatch.setattr(mm_targets_service, "resolve_target", fake_resolve)


async def test_new_message_scheduled_resolve_token_invalid_401(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_account(session, user_id)

    async def boom(*a, **k):
        raise MattermostTokenInvalidError("nope")

    monkeypatch.setattr(mm_targets_service, "resolve_target", boom)
    r = await logged_in_client.post(
        "/api/scheduled-posts",
        json={
            "account_id": acct,
            "content": "x",
            "scheduled_at": _future_iso(),
            "channel_id": "c1",
        },
    )
    assert r.status_code == 401


async def test_new_message_scheduled_resolve_upstream_502(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_account(session, user_id)

    async def boom(*a, **k):
        raise MattermostError("upstream", status_code=500)

    monkeypatch.setattr(mm_targets_service, "resolve_target", boom)
    r = await logged_in_client.post(
        "/api/scheduled-posts",
        json={
            "account_id": acct,
            "content": "x",
            "scheduled_at": _future_iso(),
            "channel_id": "c1",
        },
    )
    assert r.status_code == 502


async def test_new_message_scheduled_at_in_past_400(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_account(session, user_id)
    await _patch_resolve(monkeypatch, acct)
    past = (datetime.now(UTC) - timedelta(hours=1)).isoformat()
    r = await logged_in_client.post(
        "/api/scheduled-posts",
        json={"account_id": acct, "content": "x", "scheduled_at": past, "channel_id": "c-26chars"},
    )
    assert r.status_code == 400


async def test_new_message_scheduled_missing_file_ref_400(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_account(session, user_id)
    await _patch_resolve(monkeypatch, acct)
    r = await logged_in_client.post(
        "/api/scheduled-posts",
        json={
            "account_id": acct,
            "content": "x",
            "scheduled_at": _future_iso(),
            "channel_id": "c-26chars",
            "file_refs": ["nope"],
        },
    )
    assert r.status_code == 400


async def test_messages_missing_file_ref_400(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_account(session, user_id)
    await _patch_resolve(monkeypatch, acct)
    r = await logged_in_client.post(
        "/api/messages",
        json={"account_id": acct, "content": "x", "channel_id": "c-26chars", "file_refs": ["nope"]},
    )
    assert r.status_code == 400


async def test_messages_create_post_token_invalid_401(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_account(session, user_id)
    await _patch_resolve(monkeypatch, acct)

    async def boom(self, **k):
        raise MattermostTokenInvalidError("nope")

    monkeypatch.setattr("waggle.api.outgoing_posts.MattermostClient.create_post", boom)
    r = await logged_in_client.post(
        "/api/messages", json={"account_id": acct, "content": "x", "channel_id": "c-26chars"}
    )
    assert r.status_code == 401


async def test_messages_create_post_upstream_502(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_account(session, user_id)
    await _patch_resolve(monkeypatch, acct)

    async def boom(self, **k):
        raise MattermostError("upstream", status_code=500)

    monkeypatch.setattr("waggle.api.outgoing_posts.MattermostClient.create_post", boom)
    r = await logged_in_client.post(
        "/api/messages", json={"account_id": acct, "content": "x", "channel_id": "c-26chars"}
    )
    assert r.status_code == 502


async def test_messages_create_post_permanent_404_maps_to_4xx(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """A permanent MM rejection (404) surfaces as that 4xx with a Dutch reason,
    not an opaque 502 the user would wrongly retry."""
    acct = await _seed_account(session, user_id)
    await _patch_resolve(monkeypatch, acct)

    async def boom(self, **k):
        raise MattermostError("gone", status_code=404)

    monkeypatch.setattr("waggle.api.outgoing_posts.MattermostClient.create_post", boom)
    r = await logged_in_client.post(
        "/api/messages", json={"account_id": acct, "content": "x", "channel_id": "c-26chars"}
    )
    assert r.status_code == 404
    assert r.json()["detail"] == "Dit kanaal bestaat niet meer."


async def test_messages_create_post_no_status_502(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """A network-level MM error (no HTTP status) stays a 502 upstream error."""
    acct = await _seed_account(session, user_id)
    await _patch_resolve(monkeypatch, acct)

    async def boom(self, **k):
        raise MattermostError("connection reset")

    monkeypatch.setattr("waggle.api.outgoing_posts.MattermostClient.create_post", boom)
    r = await logged_in_client.post(
        "/api/messages", json={"account_id": acct, "content": "x", "channel_id": "c-26chars"}
    )
    assert r.status_code == 502


async def test_messages_empty_channel_id_routes_to_dm(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """An empty channel_id next to a valid dm_user_id is normalized to None, so the
    request routes to the DM branch instead of failing on the empty channel."""
    acct = await _seed_account(session, user_id)
    seen: dict = {}

    async def fake_resolve(client, uid, account_id, *, channel_id, dm_user_id, dry_run=False):
        seen["channel_id"] = channel_id
        seen["dm_user_id"] = dm_user_id
        return _resolved(account_id, channel_id="dm-26chars", ctype="D")

    async def fake_create_post(
        self, *, channel_id, message, root_id=None, file_ids=None, pending_post_id=None
    ):
        return MMPost(
            id="p9",
            channel_id=channel_id,
            user_id="me",
            message=message,
            create_at_ms=1,
            root_id=None,
        )

    monkeypatch.setattr(mm_targets_service, "resolve_target", fake_resolve)
    monkeypatch.setattr("waggle.api.outgoing_posts.MattermostClient.create_post", fake_create_post)
    r = await logged_in_client.post(
        "/api/messages",
        json={"account_id": acct, "content": "hi", "channel_id": "", "dm_user_id": "u-26chars"},
    )
    assert r.status_code == 201
    assert seen == {"channel_id": None, "dm_user_id": "u-26chars"}


async def test_messages_create_post_value_error_400(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_account(session, user_id)
    await _patch_resolve(monkeypatch, acct)

    async def boom(self, **k):
        raise ValueError("too many files")

    monkeypatch.setattr("waggle.api.outgoing_posts.MattermostClient.create_post", boom)
    r = await logged_in_client.post(
        "/api/messages", json={"account_id": acct, "content": "x", "channel_id": "c-26chars"}
    )
    assert r.status_code == 400


async def test_messages_file_missing_on_disk_400(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_account(session, user_id)
    await _patch_resolve(monkeypatch, acct)
    monkeypatch.setattr(
        ops,
        "_file_entries_from_refs",
        lambda refs, uid: [{"ref": "r1", "name": "a", "mime": "text/plain", "size": 1}],
    )

    async def boom(client, channel_id, files, user_id):
        raise ops.FileMissingOnDiskError("r1")

    monkeypatch.setattr(ops, "upload_files_to_mm", boom)
    r = await logged_in_client.post(
        "/api/messages",
        json={"account_id": acct, "content": "x", "channel_id": "c-26chars", "file_refs": ["r1"]},
    )
    assert r.status_code == 400


async def test_messages_with_files_uploads_and_audits(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_account(session, user_id)
    await _patch_resolve(monkeypatch, acct)
    monkeypatch.setattr(
        ops,
        "_file_entries_from_refs",
        lambda refs, uid: [{"ref": "r1", "name": "a", "mime": "text/plain", "size": 1}],
    )

    async def fake_upload(client, channel_id, files, user_id):
        return ["fid-1"]

    async def fake_create_post(
        self, *, channel_id, message, root_id=None, file_ids=None, pending_post_id=None
    ):
        assert file_ids == ["fid-1"]
        return MMPost(
            id="p2",
            channel_id=channel_id,
            user_id="me",
            message=message,
            create_at_ms=1,
            root_id=None,
        )

    monkeypatch.setattr(ops, "upload_files_to_mm", fake_upload)
    monkeypatch.setattr(ops, "_delete_orphan_refs", lambda *a, **k: _noop())
    monkeypatch.setattr("waggle.api.outgoing_posts.MattermostClient.create_post", fake_create_post)
    r = await logged_in_client.post(
        "/api/messages",
        json={
            "account_id": acct,
            "content": "hallo",
            "channel_id": "c-26chars",
            "file_refs": ["r1"],
        },
    )
    assert r.status_code == 201
    assert r.json()["post_id"] == "p2"

    # Sending an attachment to MM is audited (data leaving to a third party); the
    # message path must log it just like the reply path does.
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
    assert events[0].detail_json["mode"] == "message"


async def _noop():
    return None
