"""Sync endpoints: triggers and status."""

import uuid
from typing import Annotated, Literal, cast

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..models import SyncLog, User
from ..models.sync_log import SyncProvider
from ..schemas._types import UtcDatetime
from ..services import account_service
from .deps import db_session, require_user

router = APIRouter(prefix="/api/sync", tags=["sync"])


class SyncStatusEntry(BaseModel):
    provider: Literal["mattermost"]
    last_started_at: UtcDatetime | None
    last_finished_at: UtcDatetime | None
    last_status: Literal["success", "error"] | None
    last_error: str | None


class SyncStatusResponse(BaseModel):
    mattermost: SyncStatusEntry


async def _latest_log(
    session: AsyncSession, user_id: uuid.UUID, provider: SyncProvider
) -> SyncLog | None:
    q = (
        select(SyncLog)
        .where(
            SyncLog.user_id == user_id,
            SyncLog.provider == provider,
            SyncLog.finished_at.is_not(None),
        )
        .order_by(SyncLog.id.desc())
        .limit(1)
    )
    r = await session.execute(q)
    return r.scalar_one_or_none()


@router.get("/status")
async def sync_status(
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> SyncStatusResponse:
    mm_log = await _latest_log(session, user.id, SyncProvider.MATTERMOST)
    return SyncStatusResponse(
        mattermost=SyncStatusEntry(
            provider=SyncProvider.MATTERMOST.value,
            last_started_at=mm_log.started_at if mm_log else None,
            last_finished_at=mm_log.finished_at if mm_log else None,
            last_status=cast(Literal["success", "error"] | None, mm_log.status) if mm_log else None,
            last_error=mm_log.error_message if mm_log else None,
        ),
    )


@router.post("/{provider}")
async def trigger_sync(
    provider: str,
    background: BackgroundTasks,
    user: Annotated[User, Depends(require_user)],
) -> dict:
    if provider != SyncProvider.MATTERMOST:
        raise HTTPException(status_code=400, detail="unknown provider")
    # Import here to avoid circular imports.
    from ..sync_runner import trigger_provider_sync

    background.add_task(trigger_provider_sync, user.id, provider)
    return {"triggered": True, "provider": provider}


@router.post("/account/{account_id}")
async def trigger_account_sync_endpoint(
    account_id: uuid.UUID,
    background: BackgroundTasks,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> dict:
    """Sync one connected server now (the per-row button)."""
    account = await account_service.get_account_by_id(session, user.id, account_id)
    if account is None:
        raise HTTPException(status_code=404, detail="account not found")
    from ..sync_runner import trigger_account_sync

    background.add_task(trigger_account_sync, user.id, account_id)
    return {"triggered": True, "account_id": account_id}
