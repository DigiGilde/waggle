"""Integration tests for the retention sweep loop.

The runner opens its own session_scope() against the shared engine, so the
`session` fixture from conftest.py does not work here: these tests use a
module-local `shared_session` fixture bound to that same engine.
"""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta

import pytest
import pytest_asyncio
from sqlalchemy import select, text

from tests.conftest import test_schema_name as schema_name
from waggle.db import get_session_factory, reset_engine_for_tests
from waggle.models import AuditEvent, Base, Card, OutgoingPost, SettingsRow, User
from waggle.models.outgoing_post import OutgoingState
from waggle.services import cleanup_runner, outgoing_post_service, retention_service

NOW = datetime(2026, 7, 25, 12, 0, tzinfo=UTC)


@pytest_asyncio.fixture
async def shared_session():
    from waggle.config import get_settings

    get_settings.cache_clear()
    reset_engine_for_tests()

    from waggle.db import get_engine

    schema = schema_name()
    engine = get_engine()
    async with engine.begin() as conn:
        await conn.execute(text(f'CREATE SCHEMA IF NOT EXISTS "{schema}"'))
        await conn.run_sync(Base.metadata.create_all)

    factory = get_session_factory()
    async with factory() as s:
        yield s

    async with engine.begin() as conn:
        await conn.execute(text(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE'))
    await engine.dispose()
    reset_engine_for_tests()


async def _make_user(session, sub: str) -> str:
    user = User(oidc_sub=sub, email=f"{sub}@example.com", terms_version=1)
    session.add(user)
    await session.flush()
    return user.id


async def _settings(
    session, user_id: str, *, posts_days: int | None = 90, cards_days: int | None = 90
) -> None:
    """Insert a settings row with the given retention windows.

    Assigning None on the constructor does not stick: both columns carry a
    Python-side default of 90, and SQLAlchemy applies that whenever the value
    is None at INSERT time. Only an UPDATE writes the NULL that means "off".
    """
    row = SettingsRow(user_id=user_id)
    session.add(row)
    await session.flush()
    row.retention_finished_posts_days = posts_days
    row.retention_completed_cards_days = cards_days
    await session.flush()


def _card(user_id: str, source_id: str, completed_at: datetime) -> Card:
    return Card(
        user_id=user_id,
        source="mattermost",
        source_id=source_id,
        track="inbox",
        position=100,
        source_data={},
        completed_at=completed_at,
    )


async def _audit_rows(session) -> list[AuditEvent]:
    q = select(AuditEvent).where(AuditEvent.event_type == "retention_purged")
    return list((await session.execute(q)).scalars().all())


async def test_sweep_skips_users_with_retention_off(shared_session, monkeypatch) -> None:
    """Both columns NULL means the user is skipped outright - not even a
    transaction is opened for them - while the next user is still processed."""
    seen: list[str] = []
    real_purge_user = cleanup_runner._purge_one_user

    async def spy(user_id, *args):
        seen.append(user_id)
        return await real_purge_user(user_id, *args)

    monkeypatch.setattr(cleanup_runner, "_purge_one_user", spy)

    off_id = await _make_user(shared_session, "ret-off")
    on_id = await _make_user(shared_session, "ret-off-neighbour")
    await _settings(shared_session, off_id, posts_days=None, cards_days=None)
    await _settings(shared_session, on_id, posts_days=None, cards_days=90)
    shared_session.add(_card(off_id, "p-off", NOW - timedelta(days=4000)))
    shared_session.add(_card(on_id, "p-neighbour", NOW - timedelta(days=100)))
    await shared_session.commit()

    totals = await cleanup_runner.run_retention_sweep_once(now=NOW)

    assert seen == [on_id]
    assert totals == {"finished_posts": 0, "completed_cards": 1}
    remaining = (await shared_session.execute(select(Card))).scalars().all()
    assert [c.source_id for c in remaining] == ["p-off"]


async def test_sweep_removes_old_cards_and_reports_counts(shared_session) -> None:
    user_id = await _make_user(shared_session, "ret-on")
    await _settings(shared_session, user_id, posts_days=None, cards_days=90)
    shared_session.add(_card(user_id, "p-on", NOW - timedelta(days=100)))
    await shared_session.commit()

    totals = await cleanup_runner.run_retention_sweep_once(now=NOW)

    assert totals["completed_cards"] == 1
    assert (await shared_session.execute(select(Card))).scalars().all() == []


async def test_sweep_removes_old_finished_posts(shared_session) -> None:
    """Only the posts column is set: the card purge must not run for this user."""
    user_id = await _make_user(shared_session, "ret-posts")
    await _settings(shared_session, user_id, posts_days=90, cards_days=None)
    card = _card(user_id, "p-posts", NOW - timedelta(days=100))
    shared_session.add(card)
    await shared_session.flush()
    post = OutgoingPost(
        user_id=user_id, card_id=card.id, state=OutgoingState.SENT, content="msg", files=[]
    )
    shared_session.add(post)
    await shared_session.flush()
    post.updated_at = NOW - timedelta(days=100)
    await shared_session.commit()

    totals = await cleanup_runner.run_retention_sweep_once(now=NOW)

    assert totals == {"finished_posts": 1, "completed_cards": 0}
    assert (await shared_session.execute(select(OutgoingPost))).scalars().all() == []
    # The card is well past its age but its category is switched off.
    assert (await shared_session.execute(select(Card))).scalars().all() != []


async def test_sweep_emits_an_audit_event_with_the_counts(shared_session) -> None:
    user_id = await _make_user(shared_session, "ret-audit")
    await _settings(shared_session, user_id, posts_days=None, cards_days=90)
    shared_session.add(_card(user_id, "p-audit", NOW - timedelta(days=100)))
    await shared_session.commit()

    await cleanup_runner.run_retention_sweep_once(now=NOW)

    rows = await _audit_rows(shared_session)
    assert len(rows) == 1
    assert rows[0].user_id == user_id
    assert rows[0].detail_json == {"finished_posts": 0, "completed_cards": 1}


async def test_sweep_still_purges_in_dry_run(shared_session, monkeypatch) -> None:
    """Retention deletion is a privacy obligation, not a Mattermost write, so
    unlike cleanup_loop and scheduled_loop this sweep has no dry-run bypass."""
    dry = cleanup_runner.get_settings().model_copy(update={"dry_run": True})
    monkeypatch.setattr(cleanup_runner, "get_settings", lambda: dry)

    user_id = await _make_user(shared_session, "ret-dry")
    await _settings(shared_session, user_id, posts_days=None, cards_days=90)
    shared_session.add(_card(user_id, "p-dry", NOW - timedelta(days=100)))
    await shared_session.commit()

    totals = await cleanup_runner.run_retention_sweep_once(now=NOW)

    assert totals["completed_cards"] == 1


async def test_sweep_never_creates_a_settings_row(shared_session) -> None:
    """Settings rows are lazy. Reading them through get_settings_row() would
    manufacture one for every user that has none."""
    user_id = await _make_user(shared_session, "ret-rowless")
    shared_session.add(_card(user_id, "p-rowless", NOW - timedelta(days=4000)))
    await shared_session.commit()

    totals = await cleanup_runner.run_retention_sweep_once(now=NOW)

    assert totals == {"finished_posts": 0, "completed_cards": 0}
    assert (await shared_session.execute(select(SettingsRow))).scalars().all() == []
    assert (await shared_session.execute(select(Card))).scalars().all() != []


async def test_sweep_emits_nothing_when_it_removed_nothing(shared_session) -> None:
    user_id = await _make_user(shared_session, "ret-quiet")
    await _settings(shared_session, user_id, posts_days=90, cards_days=90)
    await shared_session.commit()

    await cleanup_runner.run_retention_sweep_once(now=NOW)

    assert await _audit_rows(shared_session) == []


async def test_sweep_without_a_clock_uses_the_current_time(shared_session) -> None:
    """The loop calls it with no argument; the cutoff then comes off utcnow()."""
    from waggle.models.base import utcnow

    user_id = await _make_user(shared_session, "ret-clock")
    await _settings(shared_session, user_id, posts_days=None, cards_days=90)
    shared_session.add(_card(user_id, "p-clock", utcnow() - timedelta(days=100)))
    await shared_session.commit()

    totals = await cleanup_runner.run_retention_sweep_once()

    assert totals["completed_cards"] == 1


async def test_sweep_releases_bytes_only_after_the_delete_commits(
    shared_session, monkeypatch
) -> None:
    """A ref is released through _delete_orphan_refs, in its own transaction.

    Releasing inside the purge transaction would delete bytes a rollback then
    keeps rows for, so the check is that the purge session has committed and
    closed by the time the release runs.
    """
    user_id = await _make_user(shared_session, "ret-bytes")
    await _settings(shared_session, user_id, posts_days=90, cards_days=None)
    card = _card(user_id, "p-bytes", NOW - timedelta(days=100))
    shared_session.add(card)
    await shared_session.flush()
    post = OutgoingPost(
        user_id=user_id,
        card_id=card.id,
        state=OutgoingState.SENT,
        content="msg",
        files=[{"ref": "r1", "name": "a.txt", "mime": "text/plain", "size": 1}],
    )
    shared_session.add(post)
    await shared_session.flush()
    post.updated_at = NOW - timedelta(days=100)
    await shared_session.commit()

    seen: dict[str, object] = {}
    real_purge = retention_service.purge_finished_posts

    async def spy_purge(session, *args, **kwargs):
        seen["purge_session"] = session
        return await real_purge(session, *args, **kwargs)

    async def spy_release(session, refs, owner_id):
        purge_session = seen["purge_session"]
        seen["same_session"] = session is purge_session
        seen["purge_still_open"] = purge_session.in_transaction()
        seen["refs"] = set(refs)
        seen["owner_id"] = owner_id

    monkeypatch.setattr(retention_service, "purge_finished_posts", spy_purge)
    monkeypatch.setattr(outgoing_post_service, "_delete_orphan_refs", spy_release)

    await cleanup_runner.run_retention_sweep_once(now=NOW)

    assert seen["refs"] == {"r1"}
    assert seen["owner_id"] == user_id
    assert seen["same_session"] is False
    assert seen["purge_still_open"] is False


async def test_sweep_deletes_the_bytes_of_a_purged_post(
    shared_session, tmp_path, monkeypatch
) -> None:
    """The purge is not just a DB delete: the parked file must leave disk too."""
    from waggle.config import get_settings
    from waggle.services import outgoing_files

    monkeypatch.setenv("WAGGLE_DATA_DIR", str(tmp_path))
    get_settings.cache_clear()

    user_id = await _make_user(shared_session, "ret-file-bytes")
    await _settings(shared_session, user_id, posts_days=90, cards_days=None)
    card = _card(user_id, "p-file-bytes", NOW - timedelta(days=100))
    shared_session.add(card)
    await shared_session.flush()
    stored = outgoing_files.store_upload(
        user_id=user_id, filename="oud.txt", content=b"weg", mime="text/plain"
    )
    post = OutgoingPost(
        user_id=user_id,
        card_id=card.id,
        state=OutgoingState.SENT,
        content="msg",
        files=[{"ref": stored.ref, "name": "oud.txt", "mime": "text/plain", "size": 3}],
    )
    shared_session.add(post)
    await shared_session.flush()
    post.updated_at = NOW - timedelta(days=100)
    await shared_session.commit()

    await cleanup_runner.run_retention_sweep_once(now=NOW)

    with pytest.raises(outgoing_files.FileNotFoundLocalError):
        outgoing_files.stat_ref(stored.ref, user_id)

    get_settings.cache_clear()


async def test_sweep_spares_a_ref_a_live_draft_still_holds(
    shared_session, tmp_path, monkeypatch
) -> None:
    """Editing a scheduled post cancels the row and hangs its files on the new
    draft, so a dead row and a live one can legitimately share a ref. Purging
    the dead row must not take bytes the live draft still needs (commit
    8d3a67c had to repair the opposite of this once).
    """
    from waggle.config import get_settings
    from waggle.services import outgoing_files

    monkeypatch.setenv("WAGGLE_DATA_DIR", str(tmp_path))
    get_settings.cache_clear()

    user_id = await _make_user(shared_session, "ret-shared-ref")
    await _settings(shared_session, user_id, posts_days=90, cards_days=None)
    card = _card(user_id, "p-shared-ref", NOW - timedelta(days=100))
    shared_session.add(card)
    await shared_session.flush()
    stored = outgoing_files.store_upload(
        user_id=user_id, filename="gedeeld.txt", content=b"blijf", mime="text/plain"
    )
    entry = [{"ref": stored.ref, "name": "gedeeld.txt", "mime": "text/plain", "size": 5}]
    dead = OutgoingPost(
        user_id=user_id, card_id=card.id, state=OutgoingState.CANCELLED, content="oud", files=entry
    )
    shared_session.add(dead)
    shared_session.add(
        OutgoingPost(
            user_id=user_id,
            card_id=card.id,
            state=OutgoingState.DRAFT,
            content="nieuw",
            files=entry,
        )
    )
    await shared_session.flush()
    dead.updated_at = NOW - timedelta(days=100)
    await shared_session.commit()

    await cleanup_runner.run_retention_sweep_once(now=NOW)

    assert outgoing_files.stat_ref(stored.ref, user_id).ref == stored.ref

    get_settings.cache_clear()


async def test_a_second_sweep_picks_up_the_remainder(shared_session, monkeypatch) -> None:
    """One tick removes at most RETENTION_BATCH_SIZE rows per user per category.

    The card purge feeds the batch into an IN (...), and a statement can only carry
    so many bind parameters - so the batch is bounded and the rest waits a tick.
    """
    monkeypatch.setattr(cleanup_runner, "RETENTION_BATCH_SIZE", 1)
    user_id = await _make_user(shared_session, "ret-batch")
    await _settings(shared_session, user_id, posts_days=None, cards_days=90)
    for i in range(2):
        shared_session.add(_card(user_id, f"p-batch-{i}", NOW - timedelta(days=100)))
    await shared_session.commit()

    first = await cleanup_runner.run_retention_sweep_once(now=NOW)
    second = await cleanup_runner.run_retention_sweep_once(now=NOW)
    third = await cleanup_runner.run_retention_sweep_once(now=NOW)

    assert [first["completed_cards"], second["completed_cards"], third["completed_cards"]] == [
        1,
        1,
        0,
    ]
    assert (await shared_session.execute(select(Card))).scalars().all() == []


async def test_a_second_sweep_picks_up_the_remaining_finished_posts(
    shared_session, monkeypatch
) -> None:
    monkeypatch.setattr(cleanup_runner, "RETENTION_BATCH_SIZE", 1)
    user_id = await _make_user(shared_session, "ret-batch-posts")
    await _settings(shared_session, user_id, posts_days=90, cards_days=None)
    card = _card(user_id, "p-batch-posts", NOW - timedelta(days=100))
    shared_session.add(card)
    await shared_session.flush()
    for _ in range(2):
        post = OutgoingPost(
            user_id=user_id, card_id=card.id, state=OutgoingState.SENT, content="msg", files=[]
        )
        shared_session.add(post)
        await shared_session.flush()
        post.updated_at = NOW - timedelta(days=100)
    await shared_session.commit()

    first = await cleanup_runner.run_retention_sweep_once(now=NOW)
    second = await cleanup_runner.run_retention_sweep_once(now=NOW)

    assert [first["finished_posts"], second["finished_posts"]] == [1, 1]
    assert (await shared_session.execute(select(OutgoingPost))).scalars().all() == []


async def test_one_users_failure_does_not_stop_the_sweep(shared_session, monkeypatch) -> None:
    """Retention is an obligation per user; a broken account must not block the rest."""
    bad_id = await _make_user(shared_session, "ret-bad")
    good_id = await _make_user(shared_session, "ret-good")
    for uid, sid in ((bad_id, "p-bad"), (good_id, "p-good")):
        await _settings(shared_session, uid, posts_days=None, cards_days=90)
        shared_session.add(_card(uid, sid, NOW - timedelta(days=100)))
    await shared_session.commit()

    real_purge = retention_service.purge_completed_cards

    async def flaky(session, owner_id, *args, **kwargs):
        if owner_id == bad_id:
            raise RuntimeError("kapot")
        return await real_purge(session, owner_id, *args, **kwargs)

    monkeypatch.setattr(retention_service, "purge_completed_cards", flaky)

    totals = await cleanup_runner.run_retention_sweep_once(now=NOW)

    assert totals["completed_cards"] == 1
    remaining = (await shared_session.execute(select(Card))).scalars().all()
    assert [c.user_id for c in remaining] == [bad_id]


async def test_sweep_lets_a_cancellation_through(shared_session, monkeypatch) -> None:
    """Shutdown is not a per-user failure: it must not be swallowed and retried."""
    user_id = await _make_user(shared_session, "ret-cancel")
    await _settings(shared_session, user_id, posts_days=None, cards_days=90)
    shared_session.add(_card(user_id, "p-cancel", NOW - timedelta(days=100)))
    await shared_session.commit()

    async def cancelled(*args):
        raise asyncio.CancelledError

    monkeypatch.setattr(cleanup_runner, "_purge_one_user", cancelled)

    with pytest.raises(asyncio.CancelledError):
        await cleanup_runner.run_retention_sweep_once(now=NOW)


async def test_loop_logs_the_totals_of_a_completed_tick(monkeypatch) -> None:
    calls = {"n": 0}

    async def totals(now=None):
        calls["n"] += 1
        if calls["n"] == 1:
            return {"finished_posts": 2, "completed_cards": 3}
        raise asyncio.CancelledError

    monkeypatch.setattr(cleanup_runner, "run_retention_sweep_once", totals)
    monkeypatch.setattr(cleanup_runner, "RETENTION_SWEEP_INTERVAL_SECONDS", 0)

    with pytest.raises(asyncio.CancelledError):
        await cleanup_runner.retention_sweep_loop()

    assert calls["n"] == 2


async def test_loop_swallows_an_error_and_carries_on(monkeypatch) -> None:
    calls = {"n": 0}

    async def boom(now=None):
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("kapot")
        raise asyncio.CancelledError

    monkeypatch.setattr(cleanup_runner, "run_retention_sweep_once", boom)
    monkeypatch.setattr(cleanup_runner, "RETENTION_SWEEP_INTERVAL_SECONDS", 0)

    with pytest.raises(asyncio.CancelledError):
        await cleanup_runner.retention_sweep_loop()

    assert calls["n"] == 2


async def test_loop_reraises_cancellation(monkeypatch) -> None:
    async def cancelled(now=None):
        raise asyncio.CancelledError

    monkeypatch.setattr(cleanup_runner, "run_retention_sweep_once", cancelled)
    monkeypatch.setattr(cleanup_runner, "RETENTION_SWEEP_INTERVAL_SECONDS", 0)

    with pytest.raises(asyncio.CancelledError):
        await cleanup_runner.retention_sweep_loop()
