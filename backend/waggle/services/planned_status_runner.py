"""Tick-loop that sets a planned status at its start and clears it at its end.

Needs no recovery after a crash: a row changes only together with the commit
that follows the Mattermost call, and setting or clearing twice is harmless. An
end missed by downtime is caught up on the first tick, and so is a start as long
as the period is not over.
"""

from __future__ import annotations

import asyncio
import uuid

import structlog
from sqlalchemy import and_, or_, select

from ..config import get_settings
from ..db import session_scope
from ..models import PlannedStatus
from ..models.base import utcnow
from ..models.planned_status import PlannedStatusState
from . import planned_status_service
from .sync_service import _sanitize_error

log = structlog.get_logger(__name__)

PLANNED_STATUS_TICK_SECONDS = 30
MAX_PARALLEL_ACCOUNTS = 4


async def _accounts_with_work() -> list[uuid.UUID]:
    now = utcnow()
    q = (
        select(PlannedStatus.account_id)
        .where(
            or_(
                and_(
                    PlannedStatus.state == PlannedStatusState.SCHEDULED,
                    PlannedStatus.starts_at <= now,
                ),
                and_(
                    PlannedStatus.state == PlannedStatusState.ACTIVE,
                    PlannedStatus.ends_at <= now,
                ),
            )
        )
        .distinct()
    )
    async with session_scope() as s:
        return list((await s.execute(q)).scalars().all())


async def run_one_tick() -> None:
    sem = asyncio.Semaphore(MAX_PARALLEL_ACCOUNTS)

    async def _settle(account_id: uuid.UUID) -> None:
        async with sem:
            try:
                async with session_scope() as s:
                    await planned_status_service.settle_due(s, account_id)
            except Exception as exc:
                # One server must not keep the others from their status.
                log.exception(
                    "planned_status_settle_failed",
                    account_id=account_id,
                    error=_sanitize_error(exc),
                )

    await asyncio.gather(*(_settle(a) for a in await _accounts_with_work()))


async def planned_status_loop() -> None:
    """Background loop, started from sync_runner.lifespan."""
    if get_settings().dry_run:
        log.info("planned_status_loop_disabled_dry_run")
        return
    log.info("planned_status_loop_started", interval=PLANNED_STATUS_TICK_SECONDS)
    while True:
        try:
            await run_one_tick()
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            log.exception("planned_status_loop_error", error=_sanitize_error(exc))
        await asyncio.sleep(PLANNED_STATUS_TICK_SECONDS)


__all__ = ["PLANNED_STATUS_TICK_SECONDS", "planned_status_loop", "run_one_tick"]
