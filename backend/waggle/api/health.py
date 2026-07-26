"""Health endpoint - DB-ping + background-task status (issue #120).

Returns 503 (Service Unavailable) when the DB ping fails or any of the
background loops (sync, cleanup, scheduled, audit_purge, jti_purge,
orphan_file_sweep, retention_sweep) is in "crashed" state. Body always includes
diagnostic info regardless of status code.
"""

from typing import Annotated

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from ..sync_runner import get_task_statuses
from .deps import db_session

router = APIRouter(prefix="/api", tags=["health"])


@router.get("/health")
async def health(
    response: Response,
    session: Annotated[AsyncSession, Depends(db_session)],
) -> dict:
    try:
        await session.execute(text("SELECT 1"))
        db_ok = True
    except Exception:  # noqa: BLE001 - degrade gracefully on DB ping failure
        db_ok = False
    tasks = get_task_statuses()
    any_crashed = any(s == "crashed" for s in tasks.values())
    healthy = db_ok and not any_crashed
    if not healthy:
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
    return {
        "status": "ok" if healthy else "degraded",
        "db": db_ok,
        "tasks": tasks,
    }
