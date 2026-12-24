"""Sync-loop orchestrator - lifespan-task + manual triggers via asyncio.Lock."""

from __future__ import annotations

import asyncio
import contextlib
import time
import uuid
from collections import deque
from collections.abc import Awaitable, Callable
from contextlib import asynccontextmanager

import structlog
from sqlalchemy import select, update

from .config import get_settings
from .db import session_scope
from .models import SyncLog
from .models.sync_log import SyncStatus
from .services.sync_service import _sanitize_error, run_provider_sync

log = structlog.get_logger(__name__)

_sync_semaphore = asyncio.Semaphore(3)
_loop_task: asyncio.Task | None = None
_cleanup_loop_task: asyncio.Task | None = None
_scheduled_loop_task: asyncio.Task | None = None
_planned_status_loop_task: asyncio.Task | None = None
_audit_purge_loop_task: asyncio.Task | None = None
_jti_purge_loop_task: asyncio.Task | None = None
_orphan_sweep_loop_task: asyncio.Task | None = None
_retention_sweep_loop_task: asyncio.Task | None = None
_session_purge_loop_task: asyncio.Task | None = None

# Sliding-window restart policy for _supervised_loop (issue #120).
SUPERVISOR_MAX_RESTARTS = 3
SUPERVISOR_WINDOW_SECONDS = 3600
SUPERVISOR_RESTART_BACKOFF_SECONDS = 5.0


async def _supervised_loop(
    name: str,
    factory: Callable[[], Awaitable[None]],
    *,
    max_restarts: int = SUPERVISOR_MAX_RESTARTS,
    window_seconds: int = SUPERVISOR_WINDOW_SECONDS,
    restart_backoff_seconds: float = SUPERVISOR_RESTART_BACKOFF_SECONDS,
) -> None:
    """Run factory(), restart on unhandled exception, give up after max_restarts/window.

    Behavior:
    - factory returns normally: supervisor returns (graceful exit, e.g. dry-run).
    - factory raises CancelledError: re-raise (lifespan shutdown path).
    - factory raises Exception: record restart-time, drop expired entries from
      the sliding window, sleep restart_backoff_seconds, re-spawn.
    - When the window already holds max_restarts entries, log error and re-raise
      so the asyncio.Task ends with an exception. health.get_task_statuses()
      then reports "crashed" and /api/health returns 503.
    """
    restart_times: deque[float] = deque()
    while True:
        try:
            await factory()
            return
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            now = time.monotonic()
            cutoff = now - window_seconds
            while restart_times and restart_times[0] < cutoff:
                restart_times.popleft()
            if len(restart_times) >= max_restarts:
                log.exception(
                    "supervisor_giving_up",
                    loop=name,
                    restarts_in_window=len(restart_times),
                    window_seconds=window_seconds,
                    error=str(exc),
                )
                raise
            restart_times.append(now)
            log.warning(
                "supervisor_restarting",
                loop=name,
                restart_number=len(restart_times),
                max_restarts=max_restarts,
                error=str(exc),
            )
            await asyncio.sleep(restart_backoff_seconds)


def _task_status(task: asyncio.Task | None) -> str:
    """Map an asyncio.Task to a health-status string."""
    if task is None:
        return "absent"
    if not task.done():
        return "running"
    if task.cancelled():
        return "absent"
    if task.exception() is not None:
        return "crashed"
    return "stopped"


def get_task_statuses() -> dict[str, str]:
    """Return per-loop status for the health endpoint.

    Values: "running" | "stopped" | "crashed" | "absent".
    "stopped" means the loop returned normally (e.g. cleanup_loop / scheduled_loop
    early-return when WAGGLE_DRY_RUN is on); not an alarm.
    """
    return {
        "sync": _task_status(_loop_task),
        "cleanup": _task_status(_cleanup_loop_task),
        "scheduled": _task_status(_scheduled_loop_task),
        "planned_status": _task_status(_planned_status_loop_task),
        "audit_purge": _task_status(_audit_purge_loop_task),
        "jti_purge": _task_status(_jti_purge_loop_task),
        "orphan_file_sweep": _task_status(_orphan_sweep_loop_task),
        "retention_sweep": _task_status(_retention_sweep_loop_task),
        "session_purge": _task_status(_session_purge_loop_task),
    }


async def _cleanup_interrupted_logs() -> None:
    """Mark sync_logs without finished_at as error=interrupted."""
    from .models.base import utcnow as _utcnow

    async with session_scope() as s:
        await s.execute(
            update(SyncLog)
            .where(SyncLog.finished_at.is_(None))
            .values(
                status=SyncStatus.ERROR,
                error_message="interrupted by restart",
                finished_at=_utcnow(),
            )
        )


async def _sync_one_account(account_id: uuid.UUID) -> None:
    """Run sync for one account; update its sync-state regardless of success."""
    from .models import ConnectedAccount
    from .services import account_service
    from .services.settings_service import get_settings_row
    from .services.sync_service import run_sync

    async with _sync_semaphore, session_scope() as s:
        account = (
            await s.execute(select(ConnectedAccount).where(ConnectedAccount.id == account_id))
        ).scalar_one_or_none()
        if account is None:
            return
        try:
            settings = get_settings()
            secret = settings.secret_key.get_secret_value()
            await run_sync(s, account, secret)
            await account_service.reset_failures(s, account)
        except asyncio.CancelledError:
            raise
        except Exception as e:
            log.exception("account_sync_failed", account_id=account.id, error=_sanitize_error(e))
            await account_service.increment_failures(s, account)
        finally:
            # Determine next interval: backoff if failures, jitter built into set_next_sync_at.
            try:
                settings_row = await get_settings_row(s, account.user_id)
                interval = settings_row.sync_interval_seconds
                if account.consecutive_sync_failures > 0:
                    interval = min(2**account.consecutive_sync_failures * 60, 3600)
                await account_service.set_next_sync_at(s, account, interval)
            except Exception as e:  # noqa: BLE001 - best-effort next_sync_at update, never propagate
                log.warning("sync_next_at_update_failed", account_id=account_id, error=str(e))


async def _sync_tick_loop() -> None:
    """Tick every 30s; pick due accounts and dispatch parallel syncs (capped by semaphore)."""
    log.info("sync_tick_loop_started")
    while True:
        try:
            async with session_scope() as s:
                from .services.account_service import list_due_accounts

                due = await list_due_accounts(s)
                account_ids = [a.id for a in due]
            if account_ids:
                await asyncio.gather(
                    *(_sync_one_account(aid) for aid in account_ids),
                    return_exceptions=True,
                )
        except asyncio.CancelledError:
            raise
        except Exception as e:
            log.exception("sync_tick_loop_error", error=_sanitize_error(e))
        # CancelledError from sleep propagates to the caller and stops the loop.
        await asyncio.sleep(30)


async def trigger_provider_sync(user_id: uuid.UUID, provider: str) -> None:
    """Manual one-shot sync for a specific user + provider (called from API route)."""
    settings = get_settings()
    secret = settings.secret_key.get_secret_value()
    async with session_scope() as s:
        try:
            result = await run_provider_sync(s, user_id, provider, secret)
            log.info(
                "manual_sync_done",
                user_id=user_id,
                provider=provider,
                imported=result.imported,
            )
        except Exception as e:
            log.exception(
                "manual_sync_failed",
                user_id=user_id,
                provider=provider,
                error=_sanitize_error(e),
            )


async def trigger_account_sync(user_id: uuid.UUID, account_id: uuid.UUID) -> None:
    """Manual one-shot sync of a single connected server (per-row button).

    Scoped to user_id so a request can never sync someone else's account.
    """
    from .models import ConnectedAccount
    from .services.sync_service import run_sync

    settings = get_settings()
    secret = settings.secret_key.get_secret_value()
    async with session_scope() as s:
        account = (
            await s.execute(
                select(ConnectedAccount).where(
                    ConnectedAccount.id == account_id,
                    ConnectedAccount.user_id == user_id,
                )
            )
        ).scalar_one_or_none()
        if account is None:
            return
        try:
            await run_sync(s, account, secret)
        except Exception as e:
            log.exception(
                "manual_account_sync_failed",
                user_id=user_id,
                account_id=account_id,
                error=_sanitize_error(e),
            )


def _alembic_config():
    """Build an Alembic Config bound to backend/alembic.ini.

    Imported lazily so importing waggle doesn't hard-require Alembic at module-load.
    """
    from pathlib import Path

    from alembic.config import Config as AlembicConfig

    cfg_path = Path(__file__).resolve().parent.parent / "alembic.ini"
    cfg = AlembicConfig(str(cfg_path))
    # In-process run: keep env.py from re-configuring logging (see alembic/env.py).
    cfg.attributes["configure_logger"] = False
    return cfg


async def _run_migrations() -> None:
    """Apply outstanding Alembic migrations.

    Runs in a worker thread because Alembic's command API is sync and uses
    asyncio.run() internally for our async env.py - that can't be called from
    inside an already-running event loop.
    """
    from alembic import command

    cfg = _alembic_config()
    await asyncio.to_thread(command.upgrade, cfg, "head")


async def _ensure_schema() -> None:
    """Apply migrations and bootstrap the synthetic dev-user (when in dev mode)."""
    await _run_migrations()

    # Bootstrap synthetic dev-user only when synthetic-auth is enabled.
    # In OIDC-only mode there is no need for it.
    if not get_settings().dev_synthetic_auth:
        return

    from devtools.dev_bootstrap import ensure_synthetic_dev_user

    await ensure_synthetic_dev_user()


@asynccontextmanager
async def lifespan(app):
    from .services.cleanup_runner import (
        audit_purge_loop,
        cleanup_loop,
        jti_purge_loop,
        orphan_file_sweep_loop,
        retention_sweep_loop,
        session_purge_loop,
    )
    from .services.outgoing_files import configure_upload_tmpdir
    from .services.planned_status_runner import planned_status_loop
    from .services.scheduled_runner import scheduled_loop

    configure_upload_tmpdir()

    settings = get_settings()
    if settings.dry_run:
        log.warning(
            "dry_run_active",
            message=(
                "WAGGLE_DRY_RUN is on - all Mattermost writes blocked. "
                "Set WAGGLE_DRY_RUN=0 in .env to enable real writes."
            ),
            environment=settings.environment,
        )

    await _ensure_schema()
    await _cleanup_interrupted_logs()
    global \
        _loop_task, \
        _cleanup_loop_task, \
        _scheduled_loop_task, \
        _planned_status_loop_task, \
        _audit_purge_loop_task, \
        _jti_purge_loop_task, \
        _orphan_sweep_loop_task, \
        _retention_sweep_loop_task, \
        _session_purge_loop_task
    _loop_task = asyncio.create_task(_supervised_loop("sync", _sync_tick_loop))
    _cleanup_loop_task = asyncio.create_task(_supervised_loop("cleanup", cleanup_loop))
    _scheduled_loop_task = asyncio.create_task(_supervised_loop("scheduled", scheduled_loop))
    _planned_status_loop_task = asyncio.create_task(
        _supervised_loop("planned_status", planned_status_loop)
    )
    _audit_purge_loop_task = asyncio.create_task(_supervised_loop("audit_purge", audit_purge_loop))
    _jti_purge_loop_task = asyncio.create_task(_supervised_loop("jti_purge", jti_purge_loop))
    _orphan_sweep_loop_task = asyncio.create_task(
        _supervised_loop("orphan_file_sweep", orphan_file_sweep_loop)
    )
    _retention_sweep_loop_task = asyncio.create_task(
        _supervised_loop("retention_sweep", retention_sweep_loop)
    )
    _session_purge_loop_task = asyncio.create_task(
        _supervised_loop("session_purge", session_purge_loop)
    )
    try:
        yield
    finally:
        for task_ref in (
            _session_purge_loop_task,
            _retention_sweep_loop_task,
            _orphan_sweep_loop_task,
            _jti_purge_loop_task,
            _audit_purge_loop_task,
            _planned_status_loop_task,
            _scheduled_loop_task,
            _cleanup_loop_task,
            _loop_task,
        ):
            if task_ref is not None:
                task_ref.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await task_ref
        _loop_task = None
        _cleanup_loop_task = None
        _scheduled_loop_task = None
        _planned_status_loop_task = None
        _audit_purge_loop_task = None
        _jti_purge_loop_task = None
        _orphan_sweep_loop_task = None
        _retention_sweep_loop_task = None
        _session_purge_loop_task = None
        log.info("sync_loop_stopped")
