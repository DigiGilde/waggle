"""Unit tests for the card-less service paths in outgoing_post_service:
get/upsert/delete_new_message_draft (the per-user singleton) and
create_scheduled_cardless (+ _find_by_idempotency).
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from unittest.mock import patch

import pytest
from sqlalchemy.exc import IntegrityError

from waggle.models import ConnectedAccount, OutgoingPost
from waggle.models.outgoing_post import STATE_DRAFT, STATE_SCHEDULED
from waggle.services import outgoing_files
from waggle.services import outgoing_post_service as ops


def _future() -> datetime:
    return datetime.now(UTC) + timedelta(hours=1)


async def _make_account(session, user_id: str) -> str:
    """A card-less scheduled row needs a real account (composite FK + the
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


# --- new-message draft singleton --------------------------------------------


@pytest.mark.asyncio
async def test_upsert_new_message_draft_creates_channel_target(
    session, user_id, monkeypatch
) -> None:
    _stub_stat_ref(monkeypatch, {})
    op = await ops.upsert_new_message_draft(
        session,
        user_id,
        content="hoi",
        file_refs=[],
        channel_id="c-1",
        channel_type="O",
        channel_display_name="Town Square",
        team_display_name="Dev",
        dm_user_id=None,
        dm_display_name=None,
    )
    assert op.card_id is None
    assert op.state == STATE_DRAFT
    assert (op.channel_id, op.channel_display_name, op.team_display_name) == (
        "c-1",
        "Town Square",
        "Dev",
    )
    assert await ops.get_new_message_draft(session, user_id) is op


@pytest.mark.asyncio
async def test_upsert_new_message_draft_person_target_and_singleton(
    session, user_id, monkeypatch
) -> None:
    _stub_stat_ref(monkeypatch, {})
    first = await ops.upsert_new_message_draft(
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
    assert (first.dm_user_id, first.dm_display_name) == ("u-9", "Noor")

    # Second upsert updates the SAME singleton row (no second draft), switching
    # the target from person to channel and clearing dm_*.
    second = await ops.upsert_new_message_draft(
        session,
        user_id,
        content="b",
        file_refs=None,
        channel_id="c-2",
        channel_type="P",
        channel_display_name="Privé",
        team_display_name="Ops",
        dm_user_id=None,
        dm_display_name=None,
    )
    assert second.id == first.id
    assert second.content == "b"
    assert second.dm_user_id is None
    assert second.channel_id == "c-2"


@pytest.mark.asyncio
async def test_upsert_new_message_draft_file_patch_semantics(session, user_id, monkeypatch) -> None:
    _stub_stat_ref(
        monkeypatch,
        {
            "r-a": {"name": "a.txt", "mime": "text/plain", "size": 1},
            "r-b": {"name": "b.txt", "mime": "text/plain", "size": 1},
        },
    )
    deleted = _stub_delete_ref(monkeypatch)
    common = dict(
        channel_id="c-1",
        channel_type="O",
        channel_display_name="TS",
        team_display_name="Dev",
        dm_user_id=None,
        dm_display_name=None,
    )
    await ops.upsert_new_message_draft(
        session, user_id, content="v1", file_refs=["r-a", "r-b"], **common
    )
    # file_refs=None leaves the two attachments untouched.
    op = await ops.upsert_new_message_draft(
        session, user_id, content="v2", file_refs=None, **common
    )
    assert {f["ref"] for f in op.files} == {"r-a", "r-b"}
    assert deleted == []
    # file_refs=[] clears them; both refs become orphans and are deleted.
    op = await ops.upsert_new_message_draft(session, user_id, content="v3", file_refs=[], **common)
    assert op.files == []
    assert {ref for ref, _ in deleted} == {"r-a", "r-b"}


@pytest.mark.asyncio
async def test_upsert_new_message_draft_integrity_race_applies_to_winner(
    session, user_id, monkeypatch
) -> None:
    _stub_stat_ref(monkeypatch, {})
    # Transient (not added): stands in for the row a concurrent request committed,
    # so this session's rollback does not discard it and the re-fetch returns it.
    winner = OutgoingPost(
        id="win-id", user_id=user_id, card_id=None, state=STATE_DRAFT, content="winner"
    )

    # Force the INSERT to trip the singleton index once; the except re-fetches the
    # winner and applies this write onto it (last write wins).
    real_flush = session.flush
    n = {"c": 0}

    async def fake_flush():
        n["c"] += 1
        if n["c"] == 1:
            raise IntegrityError("boom", params=None, orig=Exception("unique"))
        return await real_flush()

    # First get() misses so we take the INSERT path; the INSERT trips the
    # singleton index; the except re-fetches the winner and applies this write.
    get_calls = {"n": 0}

    async def fake_get(sess, uid):
        get_calls["n"] += 1
        return None if get_calls["n"] == 1 else winner

    with (
        patch.object(ops, "get_new_message_draft", fake_get),
        patch.object(session, "flush", fake_flush),
    ):
        op = await ops.upsert_new_message_draft(
            session,
            user_id,
            content="mine",
            file_refs=None,
            channel_id="c-1",
            channel_type="O",
            channel_display_name="TS",
            team_display_name="Dev",
            dm_user_id=None,
            dm_display_name=None,
        )
    assert op.id == winner.id
    assert op.content == "mine"
    assert op.channel_id == "c-1"


@pytest.mark.asyncio
async def test_upsert_new_message_draft_integrity_no_winner_raises(
    session, user_id, monkeypatch
) -> None:
    _stub_stat_ref(monkeypatch, {})

    async def fake_get(sess, uid):
        return None  # both the pre-check and the post-rollback re-fetch miss

    real_flush = session.flush
    n = {"c": 0}

    async def fake_flush():
        n["c"] += 1
        if n["c"] == 1:
            raise IntegrityError("boom", params=None, orig=Exception("unique"))
        return await real_flush()

    with (
        patch.object(ops, "get_new_message_draft", fake_get),
        patch.object(session, "flush", fake_flush),
        pytest.raises(IntegrityError),
    ):
        await ops.upsert_new_message_draft(
            session,
            user_id,
            content="x",
            file_refs=None,
            channel_id=None,
            channel_type=None,
            channel_display_name=None,
            team_display_name=None,
            dm_user_id=None,
            dm_display_name=None,
        )


@pytest.mark.asyncio
async def test_delete_new_message_draft(session, user_id, monkeypatch) -> None:
    _stub_stat_ref(monkeypatch, {"r-a": {"name": "a", "mime": "text/plain", "size": 1}})
    deleted = _stub_delete_ref(monkeypatch)
    assert await ops.delete_new_message_draft(session, user_id) is False
    await ops.upsert_new_message_draft(
        session,
        user_id,
        content="x",
        file_refs=["r-a"],
        channel_id="c-1",
        channel_type="O",
        channel_display_name="TS",
        team_display_name="Dev",
        dm_user_id=None,
        dm_display_name=None,
    )
    assert await ops.delete_new_message_draft(session, user_id) is True
    assert await ops.get_new_message_draft(session, user_id) is None
    assert deleted == [("r-a", user_id)]


# --- create_scheduled_cardless ----------------------------------------------


def _cardless_kwargs(**over):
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
async def test_create_scheduled_cardless_creates_routed_row(session, user_id, monkeypatch) -> None:
    _stub_stat_ref(monkeypatch, {})
    acct = await _make_account(session, user_id)
    op = await ops.create_scheduled_cardless(session, user_id, **_cardless_kwargs(account_id=acct))
    assert op.card_id is None
    assert op.state == STATE_SCHEDULED
    assert (op.account_id, op.channel_id, op.channel_type) == (acct, "c-1", "O")


@pytest.mark.asyncio
async def test_create_scheduled_cardless_dedupes_on_key(session, user_id, monkeypatch) -> None:
    _stub_stat_ref(monkeypatch, {})
    acct = await _make_account(session, user_id)
    first = await ops.create_scheduled_cardless(
        session, user_id, **_cardless_kwargs(account_id=acct, idempotency_key="k1")
    )
    second = await ops.create_scheduled_cardless(
        session,
        user_id,
        **_cardless_kwargs(account_id=acct, idempotency_key="k1", content="different"),
    )
    assert second.id == first.id
    assert second.content == "hallo"  # returned as-is


@pytest.mark.asyncio
async def test_create_scheduled_cardless_integrity_no_key_propagates(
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
        await ops.create_scheduled_cardless(
            session, user_id, **_cardless_kwargs(idempotency_key=None)
        )


@pytest.mark.asyncio
async def test_create_scheduled_cardless_integrity_with_key_refetches(
    session, user_id, monkeypatch
) -> None:
    _stub_stat_ref(monkeypatch, {})
    # Transient stand-in for a row a concurrent request committed; the function
    # returns it directly after the re-fetch, so it is never inserted here.
    existing = OutgoingPost(
        id="pre-id", user_id=user_id, card_id=None, state=STATE_SCHEDULED, content="pre"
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
        op = await ops.create_scheduled_cardless(
            session, user_id, **_cardless_kwargs(idempotency_key="k1")
        )
    assert op.id == existing.id


@pytest.mark.asyncio
async def test_create_scheduled_cardless_integrity_with_key_no_row_raises(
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
        await ops.create_scheduled_cardless(
            session, user_id, **_cardless_kwargs(idempotency_key="k1")
        )
