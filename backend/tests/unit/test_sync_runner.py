"""Unit tests for waggle.sync_runner.

Covers:
- _cleanup_interrupted_logs: marks unfinished SyncLogs as 'error / interrupted'.
- _sync_one_account:
    - silent return when account no longer exists.
    - happy path: run_sync called + reset_failures + set_next_sync_at.
    - exception in run_sync -> increment_failures + still schedules next.
    - exception in the schedule-next-step is logged but does not propagate.
    - backoff multiplier applied when consecutive_sync_failures > 0.
- _sync_tick_loop: dispatches due accounts then sleeps; CancelledError exits.
- _sync_tick_loop: exception in the body is logged + loop continues, then is
  exited via CancelledError on the second iteration.
- trigger_provider_sync: success + exception swallowed.
- _ensure_user_id_columns / _migrate_settings_singleton: exercise the legacy
  table migrations on a hand-rolled schema.
- lifespan: starts and stops cleanly; runs the full schema bootstrap on
  a fresh DB.
"""

from __future__ import annotations

import asyncio
import contextlib
import os
import tempfile
import uuid
from pathlib import Path

import pytest

from waggle import sync_runner
from waggle.config import get_settings
from waggle.models import SyncLog
from waggle.models.base import utcnow

# ---------------------------------------------------------------------------
# _cleanup_interrupted_logs
# ---------------------------------------------------------------------------


async def test_cleanup_interrupted_logs_marks_unfinished_rows(session, user_id) -> None:
    interrupted = SyncLog(
        provider="mattermost",
        job_type="sync_poll",
        status="success",
        items_imported=0,
        items_updated=0,
        finished_at=None,
        user_id=user_id,
    )
    finished = SyncLog(
        provider="mattermost",
        job_type="sync_poll",
        status="success",
        items_imported=0,
        items_updated=0,
        finished_at=utcnow(),
        user_id=user_id,
    )
    session.add_all([interrupted, finished])
    await session.commit()

    await sync_runner._cleanup_interrupted_logs()

    await session.refresh(interrupted)
    await session.refresh(finished)
    assert interrupted.status == "error"
    assert interrupted.error_message == "interrupted by restart"
    assert interrupted.finished_at is not None
    # Already-finished log left untouched.
    assert finished.status == "success"


# ---------------------------------------------------------------------------
# _sync_one_account
# ---------------------------------------------------------------------------


async def _seed_account_for_runner(
    session, user_id: str, base_url: str = "https://mm.example/api/v4"
):
    from waggle.crypto import encrypt_token
    from waggle.models import ConnectedAccount

    secret = os.environ["WAGGLE_SECRET_KEY"]
    account = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url=base_url,
        token_encrypted=encrypt_token("token", secret),
        status="ok",
        meta={"user_id": "u1", "base_url": base_url},
    )
    session.add(account)
    await session.commit()
    return account


async def test_sync_one_account_unknown_id_returns_silently(session, user_id) -> None:
    """Bogus account id -> select returns None; function exits without action."""
    await sync_runner._sync_one_account(str(uuid.uuid4()))


async def test_sync_one_account_happy_path(session, user_id, monkeypatch) -> None:
    account = await _seed_account_for_runner(session, user_id)

    captured: dict[str, object] = {}

    async def fake_run_sync(s, acc, secret):
        captured["called"] = (acc.id, secret[:5])
        return []

    from waggle.services import sync_service

    monkeypatch.setattr(sync_service, "run_sync", fake_run_sync)

    # Force-pretend there are 0 prior failures so the regular interval path runs.
    await sync_runner._sync_one_account(account.id)

    assert "called" in captured
    await session.refresh(account)
    assert account.consecutive_sync_failures == 0
    assert account.next_sync_at is not None
    assert account.last_sync_at is not None


async def test_sync_one_account_exception_increments_failures(
    session, user_id, monkeypatch
) -> None:
    account = await _seed_account_for_runner(session, user_id)

    async def boom(*_args, **_kwargs):
        raise RuntimeError("sync exploded")

    from waggle.services import sync_service

    monkeypatch.setattr(sync_service, "run_sync", boom)

    await sync_runner._sync_one_account(account.id)

    await session.refresh(account)
    assert account.consecutive_sync_failures == 1
    # Schedule-next still ran -> next_sync_at populated.
    assert account.next_sync_at is not None


async def test_sync_one_account_failures_use_exponential_backoff(
    session, user_id, monkeypatch
) -> None:
    """When consecutive_sync_failures > 0 the next interval uses 2^N * 60 capped at 3600."""
    account = await _seed_account_for_runner(session, user_id)
    # Pre-set 2 failures; after fake_run_sync raises again it'll be 3 -> 8*60 = 480s.
    account.consecutive_sync_failures = 2
    await session.commit()

    async def boom(*_a, **_k):
        raise RuntimeError("nope")

    captured = {}

    async def fake_set_next(s, acc, interval):
        captured["interval"] = interval
        # Mirror the real impl side-effect so the test can assert.
        from datetime import timedelta as _td

        from waggle.models.base import utcnow as _now

        acc.next_sync_at = _now() + _td(seconds=interval)
        acc.last_sync_at = _now()

    from waggle.services import account_service, sync_service

    monkeypatch.setattr(sync_service, "run_sync", boom)
    monkeypatch.setattr(account_service, "set_next_sync_at", fake_set_next)

    await sync_runner._sync_one_account(account.id)

    # consecutive=3 -> 2^3 = 8 minutes = 480s (well under cap).
    assert captured["interval"] == 480


async def test_sync_one_account_failures_capped_at_one_hour(session, user_id, monkeypatch) -> None:
    account = await _seed_account_for_runner(session, user_id)
    # 2^10 minutes = 61440s -> clamps to 3600.
    account.consecutive_sync_failures = 10
    await session.commit()

    async def boom(*_a, **_k):
        raise RuntimeError("nope")

    captured = {}

    async def fake_set_next(s, acc, interval):
        captured["interval"] = interval

    from waggle.services import account_service, sync_service

    monkeypatch.setattr(sync_service, "run_sync", boom)
    monkeypatch.setattr(account_service, "set_next_sync_at", fake_set_next)

    await sync_runner._sync_one_account(account.id)

    assert captured["interval"] == 3600


async def test_sync_one_account_propagates_cancelled_error(session, user_id, monkeypatch) -> None:
    """CancelledError raised during run_sync must propagate through the
    function (the finally block still runs schedule-next first)."""
    account = await _seed_account_for_runner(session, user_id)

    async def cancel_sync(*_a, **_k):
        raise asyncio.CancelledError

    from waggle.services import sync_service

    monkeypatch.setattr(sync_service, "run_sync", cancel_sync)

    with pytest.raises(asyncio.CancelledError):
        await sync_runner._sync_one_account(account.id)


async def test_sync_one_account_finally_block_swallows_settings_failure(
    session, user_id, monkeypatch
) -> None:
    """If schedule-next raises, the function still completes without
    propagating the secondary exception."""
    account = await _seed_account_for_runner(session, user_id)

    async def fake_run_sync(s, acc, secret):
        return []

    async def boom_settings(*_a, **_k):
        raise RuntimeError("settings boom")

    from waggle.services import settings_service, sync_service

    monkeypatch.setattr(sync_service, "run_sync", fake_run_sync)
    monkeypatch.setattr(settings_service, "get_settings_row", boom_settings)

    # Should not raise.
    await sync_runner._sync_one_account(account.id)


async def test_sync_one_account_schedules_both_accounts_of_a_new_user(
    session, user_id, monkeypatch
) -> None:
    """Both syncs reach the first settings-row read at once; neither may lose
    its next_sync_at to the other's insert."""
    first = await _seed_account_for_runner(session, user_id)
    second = await _seed_account_for_runner(session, user_id, "https://mm2.example/api/v4")

    arrived = 0
    both_in = asyncio.Event()

    async def fake_run_sync(s, acc, secret):
        nonlocal arrived
        arrived += 1
        if arrived == 2:
            both_in.set()
        await both_in.wait()
        return []

    from waggle.services import sync_service

    monkeypatch.setattr(sync_service, "run_sync", fake_run_sync)

    results = await asyncio.gather(
        sync_runner._sync_one_account(first.id),
        sync_runner._sync_one_account(second.id),
        return_exceptions=True,
    )

    assert results == [None, None]
    await session.refresh(first)
    await session.refresh(second)
    assert first.next_sync_at is not None
    assert second.next_sync_at is not None


# ---------------------------------------------------------------------------
# _sync_tick_loop
# ---------------------------------------------------------------------------


async def test_sync_tick_loop_dispatches_due_then_cancels(session, user_id, monkeypatch) -> None:
    """First tick sees one due account; we then cancel via asyncio.sleep raising."""
    account = await _seed_account_for_runner(session, user_id)

    dispatched: list[str] = []

    async def fake_sync_one_account(account_id: str) -> None:
        dispatched.append(account_id)

    monkeypatch.setattr(sync_runner, "_sync_one_account", fake_sync_one_account)

    # Patch asyncio.sleep ONLY on the sync_runner module's view, not globally,
    # to avoid breaking SQLAlchemy / pytest-asyncio's own use of it.
    async def fake_sleep(_s: float) -> None:
        raise asyncio.CancelledError

    monkeypatch.setattr(sync_runner.asyncio, "sleep", fake_sleep)

    with contextlib.suppress(asyncio.CancelledError):
        await sync_runner._sync_tick_loop()

    assert dispatched == [account.id]


async def test_sync_tick_loop_exception_then_cancel(monkeypatch) -> None:
    """An exception in the body is logged; loop continues to the sleep.
    Cancelling the sleep cleanly exits the loop."""
    from waggle.services import account_service

    async def boom_due(_s):
        raise RuntimeError("DB hiccup")

    monkeypatch.setattr(account_service, "list_due_accounts", boom_due)

    async def fake_sleep(_s):
        raise asyncio.CancelledError

    monkeypatch.setattr(sync_runner.asyncio, "sleep", fake_sleep)

    with contextlib.suppress(asyncio.CancelledError):
        await sync_runner._sync_tick_loop()


async def test_sync_tick_loop_cancelled_in_body(monkeypatch) -> None:
    """CancelledError raised inside the body is re-raised (not caught by
    the generic except)."""
    from waggle.services import account_service

    async def cancel_due(_s):
        raise asyncio.CancelledError

    monkeypatch.setattr(account_service, "list_due_accounts", cancel_due)

    with pytest.raises(asyncio.CancelledError):
        await sync_runner._sync_tick_loop()


async def test_sync_tick_loop_no_due_accounts_then_cancel(session, monkeypatch) -> None:
    """No accounts due -> the gather() branch is skipped, sleep runs, cancel exits."""
    sleeps = {"count": 0}

    async def fake_sleep(_s):
        sleeps["count"] += 1
        raise asyncio.CancelledError

    monkeypatch.setattr(sync_runner.asyncio, "sleep", fake_sleep)

    with contextlib.suppress(asyncio.CancelledError):
        await sync_runner._sync_tick_loop()

    assert sleeps["count"] == 1


async def test_sync_tick_loop_cancelled_in_sleep(monkeypatch) -> None:
    """Covers the explicit re-raise on the second `try await sleep` (line 96-98)."""
    from waggle.services import account_service

    async def empty_due(_s):
        return []

    monkeypatch.setattr(account_service, "list_due_accounts", empty_due)

    async def fake_sleep(_s):
        raise asyncio.CancelledError

    monkeypatch.setattr(sync_runner.asyncio, "sleep", fake_sleep)

    with pytest.raises(asyncio.CancelledError):
        await sync_runner._sync_tick_loop()


# ---------------------------------------------------------------------------
# trigger_provider_sync
# ---------------------------------------------------------------------------


async def test_trigger_provider_sync_success(session, user_id, monkeypatch) -> None:
    captured = {}

    async def fake_run_provider_sync(s, uid, prov, secret):
        from waggle.services.sync_service import SyncResult

        captured["uid"] = uid
        captured["prov"] = prov
        return SyncResult(provider=prov, imported=2)

    from waggle.services import sync_service

    monkeypatch.setattr(sync_service, "run_provider_sync", fake_run_provider_sync)
    monkeypatch.setattr(sync_runner, "run_provider_sync", fake_run_provider_sync)

    await sync_runner.trigger_provider_sync(user_id, "mattermost")

    assert captured == {"uid": user_id, "prov": "mattermost"}


async def test_trigger_provider_sync_swallows_exceptions(session, user_id, monkeypatch) -> None:
    async def boom(*_a, **_k):
        raise RuntimeError("explode")

    monkeypatch.setattr(sync_runner, "run_provider_sync", boom)

    # No exception expected.
    await sync_runner.trigger_provider_sync(user_id, "mattermost")


# ---------------------------------------------------------------------------
# trigger_account_sync
# ---------------------------------------------------------------------------


async def test_trigger_account_sync_success(session, user_id, monkeypatch) -> None:
    account = await _seed_account_for_runner(session, user_id)
    captured: dict = {}

    async def fake_run_sync(s, acc, secret):
        captured["id"] = acc.id

    from waggle.services import sync_service

    monkeypatch.setattr(sync_service, "run_sync", fake_run_sync)

    await sync_runner.trigger_account_sync(user_id, account.id)

    assert captured == {"id": account.id}


async def test_trigger_account_sync_unknown_account_is_noop(session, user_id, monkeypatch) -> None:
    called = False

    async def fake_run_sync(*_a, **_k):
        nonlocal called
        called = True

    from waggle.services import sync_service

    monkeypatch.setattr(sync_service, "run_sync", fake_run_sync)

    await sync_runner.trigger_account_sync(user_id, uuid.uuid4())
    assert called is False


async def test_trigger_account_sync_swallows_exceptions(session, user_id, monkeypatch) -> None:
    account = await _seed_account_for_runner(session, user_id)

    async def boom(*_a, **_k):
        raise RuntimeError("explode")

    from waggle.services import sync_service

    monkeypatch.setattr(sync_service, "run_sync", boom)

    # No exception expected - the handler logs and returns.
    await sync_runner.trigger_account_sync(user_id, account.id)


# ---------------------------------------------------------------------------
# Note: the Phase 1-4 ALTER-TABLE-style migration helpers were removed in
# Phase 5 in favour of Alembic. Their dedicated tests went with them.
# Schema migrations are now exercised end-to-end by the Alembic-backed
# integration suite and the Postgres CI job.
# ---------------------------------------------------------------------------


# ---------------------------------------------------------------------------
# lifespan tests - startup and shutdown
# ---------------------------------------------------------------------------


async def _patched_lifespan_context(monkeypatch, tmp_path):
    """Common setup for lifespan tests: bypass the Alembic-backed _ensure_schema
    + _cleanup_interrupted_logs so we can drive the loop-handle bookkeeping
    against the conftest schema without needing a real migration run.

    data_dir goes to tmp_path because startup creates the upload spool dir under
    it; on the default ./data that would write into the source tree.
    """
    monkeypatch.setenv("WAGGLE_DATA_DIR", str(tmp_path))
    started = {"sync": 0, "cleanup": 0, "scheduled": 0, "planned_status": 0}
    forever = asyncio.Event()

    async def fake_sync_loop():
        started["sync"] += 1
        await forever.wait()

    async def fake_cleanup_loop():
        started["cleanup"] += 1
        await forever.wait()

    async def fake_scheduled_loop():
        started["scheduled"] += 1
        await forever.wait()

    async def fake_planned_status_loop():
        started["planned_status"] += 1
        await forever.wait()

    async def _noop_schema():
        return None

    async def _noop_cleanup_logs():
        return None

    monkeypatch.setattr(sync_runner, "_sync_tick_loop", fake_sync_loop)
    monkeypatch.setattr(sync_runner, "_ensure_schema", _noop_schema)
    monkeypatch.setattr(sync_runner, "_cleanup_interrupted_logs", _noop_cleanup_logs)

    from waggle.services import cleanup_runner, planned_status_runner, scheduled_runner

    monkeypatch.setattr(planned_status_runner, "planned_status_loop", fake_planned_status_loop)
    monkeypatch.setattr(cleanup_runner, "cleanup_loop", fake_cleanup_loop)
    monkeypatch.setattr(scheduled_runner, "scheduled_loop", fake_scheduled_loop)
    return started


async def test_lifespan_starts_and_stops_loops(monkeypatch, tmp_path) -> None:
    """Drive the FastAPI lifespan context: it must launch the loop
    tasks and cancel them cleanly on exit."""
    started = await _patched_lifespan_context(monkeypatch, tmp_path)

    monkeypatch.setenv("WAGGLE_DRY_RUN", "1")
    get_settings.cache_clear()

    from waggle.main import create_app

    app = create_app(enable_lifespan=True)
    async with app.router.lifespan_context(app):
        await asyncio.sleep(0)
        assert started["sync"] == 1
        assert started["cleanup"] == 1
        assert started["scheduled"] == 1
        assert started["planned_status"] == 1
        # Startup is the only place that moves the upload spool onto the volume.
        assert Path(tempfile.gettempdir()) == tmp_path / "tmp"
        assert sync_runner._loop_task is not None
        assert sync_runner._cleanup_loop_task is not None
        assert sync_runner._scheduled_loop_task is not None

    assert sync_runner._loop_task is None
    assert sync_runner._cleanup_loop_task is None
    assert sync_runner._scheduled_loop_task is None

    get_settings.cache_clear()


async def test_lifespan_skips_dry_run_warning_when_disabled(monkeypatch, tmp_path) -> None:
    """When dry_run=False the startup warning branch is skipped."""
    await _patched_lifespan_context(monkeypatch, tmp_path)

    monkeypatch.setenv("WAGGLE_DRY_RUN", "0")
    get_settings.cache_clear()

    from waggle.main import create_app

    app = create_app(enable_lifespan=True)
    async with app.router.lifespan_context(app):
        await asyncio.sleep(0)

    get_settings.cache_clear()


async def test_lifespan_handles_none_task_handles(monkeypatch, tmp_path) -> None:
    """When one of the loop task globals is forced to None mid-flight, the
    shutdown loop must skip that slot via the `if task_ref is not None` guard."""
    await _patched_lifespan_context(monkeypatch, tmp_path)

    monkeypatch.setenv("WAGGLE_DRY_RUN", "1")
    get_settings.cache_clear()

    from waggle.main import create_app

    app = create_app(enable_lifespan=True)
    async with app.router.lifespan_context(app):
        sync_runner._scheduled_loop_task = None

    get_settings.cache_clear()


# ---------------------------------------------------------------------------
# _supervised_loop / _task_status / get_task_statuses (issue #120)
# ---------------------------------------------------------------------------


async def test_supervised_loop_returns_when_factory_returns() -> None:
    calls = 0

    async def factory() -> None:
        nonlocal calls
        calls += 1

    await sync_runner._supervised_loop("test", factory, restart_backoff_seconds=0)
    assert calls == 1


async def test_supervised_loop_restarts_on_exception() -> None:
    calls = 0

    async def factory() -> None:
        nonlocal calls
        calls += 1
        if calls == 1:
            raise RuntimeError("first failure")

    await sync_runner._supervised_loop("test", factory, max_restarts=3, restart_backoff_seconds=0)
    assert calls == 2


async def test_supervised_loop_gives_up_after_max_restarts() -> None:
    calls = 0

    async def factory() -> None:
        nonlocal calls
        calls += 1
        raise RuntimeError(f"crash #{calls}")

    with pytest.raises(RuntimeError, match="crash #4"):
        await sync_runner._supervised_loop(
            "test",
            factory,
            max_restarts=3,
            window_seconds=3600,
            restart_backoff_seconds=0,
        )
    # 3 restarts succeeded, 4th attempt raises -> window full -> give up.
    assert calls == 4


async def test_supervised_loop_window_resets(monkeypatch) -> None:
    """When restart entries age out of the window, the budget refills."""
    calls = 0
    fake_now = [1000.0]

    def fake_monotonic() -> float:
        return fake_now[0]

    monkeypatch.setattr(sync_runner.time, "monotonic", fake_monotonic)

    async def factory() -> None:
        nonlocal calls
        calls += 1
        # Advance time well beyond the window between attempts so the
        # sliding-window stays empty and the supervisor keeps restarting.
        fake_now[0] += 7200
        if calls < 5:
            raise RuntimeError("transient")

    await sync_runner._supervised_loop(
        "test",
        factory,
        max_restarts=3,
        window_seconds=3600,
        restart_backoff_seconds=0,
    )
    assert calls == 5


async def test_supervised_loop_propagates_cancelled_error() -> None:
    started = asyncio.Event()

    async def factory() -> None:
        started.set()
        await asyncio.sleep(60)

    task = asyncio.create_task(
        sync_runner._supervised_loop("test", factory, restart_backoff_seconds=0)
    )
    await started.wait()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task


async def test_supervised_loop_cancellation_during_backoff() -> None:
    """CancelledError during the inter-restart sleep must propagate cleanly."""
    started = asyncio.Event()

    async def factory() -> None:
        started.set()
        raise RuntimeError("boom")

    task = asyncio.create_task(
        sync_runner._supervised_loop("test", factory, max_restarts=3, restart_backoff_seconds=60)
    )
    await started.wait()
    # First crash logged, supervisor now sleeping; cancel mid-backoff.
    await asyncio.sleep(0.05)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task


def test_task_status_absent_for_none() -> None:
    assert sync_runner._task_status(None) == "absent"


async def test_task_status_running_for_alive_task() -> None:
    task = asyncio.create_task(asyncio.sleep(60))
    try:
        assert sync_runner._task_status(task) == "running"
    finally:
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task


async def test_task_status_stopped_for_graceful_completion() -> None:
    async def _quick() -> None:
        return

    task = asyncio.create_task(_quick())
    await task
    assert sync_runner._task_status(task) == "stopped"


async def test_task_status_crashed_for_failed_task() -> None:
    async def _boom() -> None:
        raise RuntimeError("x")

    task = asyncio.create_task(_boom())
    with contextlib.suppress(RuntimeError):
        await task
    assert sync_runner._task_status(task) == "crashed"


async def test_task_status_absent_for_cancelled_task() -> None:
    task = asyncio.create_task(asyncio.sleep(60))
    task.cancel()
    with contextlib.suppress(asyncio.CancelledError):
        await task
    assert sync_runner._task_status(task) == "absent"


def test_get_task_statuses_keys() -> None:
    """All loop names are reported, regardless of state."""
    statuses = sync_runner.get_task_statuses()
    assert set(statuses.keys()) == {
        "sync",
        "cleanup",
        "scheduled",
        "planned_status",
        "audit_purge",
        "jti_purge",
        "orphan_file_sweep",
        "retention_sweep",
        "session_purge",
    }
