"""Unit tests for the new-message service paths in outgoing_post_service:
create/update/get/delete_new_message_draft (id-based, multiple per user) and
create_scheduled_new_message (+ _find_by_idempotency).
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from unittest.mock import patch

import pytest
from sqlalchemy.exc import IntegrityError

from waggle.models import ConnectedAccount, OutgoingPost
from waggle.models.outgoing_post import OutgoingState
from waggle.services import outgoing_files
from waggle.services import outgoing_post_service as ops


def _future() -> datetime:
    return datetime.now(UTC) + timedelta(hours=1)


async def _make_account(session, user_id: str) -> str:
    """A new-message scheduled row needs a real account (composite FK + the
    ck_outgoing_sendable_has_route invariant), so tests that insert one create it."""
    acct = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url="https://chat.example.com",
        token_encrypted=b"\x00" * 16,
        meta={},
        status="ok",
    )
    session.add(acct)
    await session.flush()
    return acct.id


def _stub_stat_ref(monkeypatch, known_refs: dict[str, dict]) -> None:
    def _fake_stat(ref: str, user_id: str):
        if ref in known_refs:
            d = known_refs[ref]
            return outgoing_files.StoredFile(
                ref=ref, name=d["name"], mime=d["mime"], size=d["size"]
            )
        raise outgoing_files.FileNotFoundLocalError(ref)

    monkeypatch.setattr(outgoing_files, "stat_ref", _fake_stat)


def _stub_delete_ref(monkeypatch) -> list[tuple[str, str]]:
    calls: list[tuple[str, str]] = []
    monkeypatch.setattr(outgoing_files, "delete_ref", lambda ref, uid: calls.append((ref, uid)))
    return calls


# --- new-message drafts: id-based, multiple per user ------------------------


def _channel_target(**over) -> dict:
    base = dict(
        channel_id="c-1",
        channel_type="O",
        channel_display_name="Town Square",
        team_display_name="Dev",
        dm_user_id=None,
        dm_display_name=None,
    )
    base.update(over)
    return base


@pytest.mark.asyncio
async def test_create_new_message_draft_channel_target(session, user_id, monkeypatch) -> None:
    _stub_stat_ref(monkeypatch, {})
    op = await ops.create_new_message_draft(
        session, user_id, content="hoi", file_refs=[], **_channel_target()
    )
    assert op.id is not None
    assert op.card_id is None
    assert op.state == OutgoingState.DRAFT
    assert (op.channel_id, op.channel_display_name, op.team_display_name) == (
        "c-1",
        "Town Square",
        "Dev",
    )
    assert await ops.get_new_message_draft_by_id(session, user_id, op.id) is op


@pytest.mark.asyncio
async def test_create_new_message_draft_person_target(session, user_id, monkeypatch) -> None:
    _stub_stat_ref(monkeypatch, {})
    op = await ops.create_new_message_draft(
        session,
        user_id,
        content="a",
        file_refs=None,
        channel_id=None,
        channel_type=None,
        channel_display_name=None,
        team_display_name=None,
        dm_user_id="u-9",
        dm_display_name="Noor",
    )
    assert (op.dm_user_id, op.dm_display_name) == ("u-9", "Noor")
    assert op.channel_id is None


@pytest.mark.asyncio
async def test_create_multiple_new_message_drafts_coexist(session, user_id, monkeypatch) -> None:
    _stub_stat_ref(monkeypatch, {})
    first = await ops.create_new_message_draft(
        session, user_id, content="a", file_refs=None, **_channel_target(channel_id="c-1")
    )
    second = await ops.create_new_message_draft(
        session, user_id, content="b", file_refs=None, **_channel_target(channel_id="c-2")
    )
    # No per-user singleton anymore: both drafts exist independently.
    assert first.id != second.id
    assert await ops.get_new_message_draft_by_id(session, user_id, first.id) is first
    assert await ops.get_new_message_draft_by_id(session, user_id, second.id) is second


@pytest.mark.asyncio
async def test_update_new_message_draft_existing(session, user_id, monkeypatch) -> None:
    _stub_stat_ref(monkeypatch, {})
    draft = await ops.create_new_message_draft(
        session,
        user_id,
        content="a",
        file_refs=None,
        channel_id=None,
        channel_type=None,
        channel_display_name=None,
        team_display_name=None,
        dm_user_id="u-9",
        dm_display_name="Noor",
    )
    # Update by id, switching the target from person to channel and clearing dm_*.
    updated = await ops.update_new_message_draft(
        session,
        user_id,
        draft.id,
        content="b",
        file_refs=None,
        **_channel_target(channel_id="c-2", channel_type="P", channel_display_name="Privé"),
    )
    assert updated is not None
    assert updated.id == draft.id
    assert updated.content == "b"
    assert updated.dm_user_id is None
    assert updated.channel_id == "c-2"


@pytest.mark.asyncio
async def test_update_new_message_draft_missing_returns_none(session, user_id, monkeypatch) -> None:
    _stub_stat_ref(monkeypatch, {})
    result = await ops.update_new_message_draft(
        session, user_id, uuid.uuid4(), content="x", file_refs=None, **_channel_target()
    )
    assert result is None


@pytest.mark.asyncio
async def test_update_new_message_draft_file_patch_semantics(session, user_id, monkeypatch) -> None:
    _stub_stat_ref(
        monkeypatch,
        {
            "r-a": {"name": "a.txt", "mime": "text/plain", "size": 1},
            "r-b": {"name": "b.txt", "mime": "text/plain", "size": 1},
        },
    )
    deleted = _stub_delete_ref(monkeypatch)
    draft = await ops.create_new_message_draft(
        session, user_id, content="v1", file_refs=["r-a", "r-b"], **_channel_target()
    )
    # file_refs=None leaves the two attachments untouched.
    op = await ops.update_new_message_draft(
        session, user_id, draft.id, content="v2", file_refs=None, **_channel_target()
    )
    assert op is not None
    assert {f["ref"] for f in op.files} == {"r-a", "r-b"}
    assert deleted == []
    # file_refs=[] clears them; both refs become orphans and are deleted.
    op = await ops.update_new_message_draft(
        session, user_id, draft.id, content="v3", file_refs=[], **_channel_target()
    )
    assert op is not None
    assert op.files == []
    assert {ref for ref, _ in deleted} == {"r-a", "r-b"}


@pytest.mark.asyncio
async def test_delete_new_message_draft_by_id(session, user_id, monkeypatch) -> None:
    _stub_stat_ref(monkeypatch, {"r-a": {"name": "a", "mime": "text/plain", "size": 1}})
    deleted = _stub_delete_ref(monkeypatch)
    draft = await ops.create_new_message_draft(
        session, user_id, content="x", file_refs=["r-a"], **_channel_target()
    )
    assert await ops.delete_new_message_draft_by_id(session, user_id, draft.id) is True
    assert await ops.get_new_message_draft_by_id(session, user_id, draft.id) is None
    assert deleted == [("r-a", user_id)]


@pytest.mark.asyncio
async def test_delete_new_message_draft_by_id_missing(session, user_id, monkeypatch) -> None:
    _stub_stat_ref(monkeypatch, {})
    _stub_delete_ref(monkeypatch)
    assert await ops.delete_new_message_draft_by_id(session, user_id, uuid.uuid4()) is False


# --- create_scheduled_new_message ----------------------------------------------


def _new_message_kwargs(**over):
    base = dict(
        account_id="acc-1",
        channel_id="c-1",
        channel_type="O",
        channel_display_name="Town Square",
        team_display_name="Dev",
        content="hallo",
        scheduled_at=_future(),
        file_refs=[],
        sequence=0,
        idempotency_key=None,
    )
    base.update(over)
    return base


@pytest.mark.asyncio
async def test_create_scheduled_new_message_creates_routed_row(
    session, user_id, monkeypatch
) -> None:
    _stub_stat_ref(monkeypatch, {})
    acct = await _make_account(session, user_id)
    op = await ops.create_scheduled_new_message(
        session, user_id, **_new_message_kwargs(account_id=acct)
    )
    assert op.card_id is None
    assert op.state == OutgoingState.SCHEDULED
    assert (op.account_id, op.channel_id, op.channel_type) == (acct, "c-1", "O")


@pytest.mark.asyncio
async def test_create_scheduled_new_message_dedupes_on_key(session, user_id, monkeypatch) -> None:
    _stub_stat_ref(monkeypatch, {})
    acct = await _make_account(session, user_id)
    first = await ops.create_scheduled_new_message(
        session, user_id, **_new_message_kwargs(account_id=acct, idempotency_key="k1")
    )
    second = await ops.create_scheduled_new_message(
        session,
        user_id,
        **_new_message_kwargs(account_id=acct, idempotency_key="k1", content="different"),
    )
    assert second.id == first.id
    assert second.content == "hallo"  # returned as-is


@pytest.mark.asyncio
async def test_create_scheduled_new_message_integrity_no_key_propagates(
    session, user_id, monkeypatch
) -> None:
    _stub_stat_ref(monkeypatch, {})
    real_flush = session.flush
    n = {"c": 0}

    async def fake_flush():
        n["c"] += 1
        if n["c"] == 1:
            raise IntegrityError("boom", params=None, orig=Exception("unique"))
        return await real_flush()

    with patch.object(session, "flush", fake_flush), pytest.raises(IntegrityError):
        await ops.create_scheduled_new_message(
            session, user_id, **_new_message_kwargs(idempotency_key=None)
        )


@pytest.mark.asyncio
async def test_create_scheduled_new_message_integrity_with_key_refetches(
    session, user_id, monkeypatch
) -> None:
    _stub_stat_ref(monkeypatch, {})
    # Transient stand-in for a row a concurrent request committed; the function
    # returns it directly after the re-fetch, so it is never inserted here.
    existing = OutgoingPost(
        id="pre-id", user_id=user_id, card_id=None, state=OutgoingState.SCHEDULED, content="pre"
    )

    # Pre-check misses (patched None), INSERT raises IntegrityError, except-branch
    # re-fetches and returns the pre-existing row.
    calls = {"n": 0}

    async def fake_find(sess, uid, key):
        calls["n"] += 1
        return None if calls["n"] == 1 else existing

    real_flush = session.flush
    fn = {"c": 0}

    async def fake_flush():
        fn["c"] += 1
        if fn["c"] == 1:
            raise IntegrityError("boom", params=None, orig=Exception("unique"))
        return await real_flush()

    with (
        patch.object(ops, "_find_by_idempotency", fake_find),
        patch.object(session, "flush", fake_flush),
    ):
        op = await ops.create_scheduled_new_message(
            session, user_id, **_new_message_kwargs(idempotency_key="k1")
        )
    assert op.id == existing.id


@pytest.mark.asyncio
async def test_create_scheduled_new_message_integrity_with_key_no_row_raises(
    session, user_id, monkeypatch
) -> None:
    _stub_stat_ref(monkeypatch, {})

    async def fake_find(sess, uid, key):
        return None  # pre-check and post-rollback re-fetch both miss

    real_flush = session.flush
    n = {"c": 0}

    async def fake_flush():
        n["c"] += 1
        if n["c"] == 1:
            raise IntegrityError("boom", params=None, orig=Exception("unique"))
        return await real_flush()

    with (
        patch.object(ops, "_find_by_idempotency", fake_find),
        patch.object(session, "flush", fake_flush),
        pytest.raises(IntegrityError),
    ):
        await ops.create_scheduled_new_message(
            session, user_id, **_new_message_kwargs(idempotency_key="k1")
        )
