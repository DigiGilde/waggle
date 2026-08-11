"""Sync endpoints: triggers and status."""

import uuid
from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..models import SyncLog, User
from ..models.sync_log import SyncProvider, SyncStatus
from ..schemas._types import UtcDatetime
from ..services import account_service
from .deps import db_session, require_user

router = APIRouter(prefix="/sync", tags=["sync"])


class SyncStatusEntry(BaseModel):
    provider: SyncProvider
    last_started_at: UtcDatetime | None
    last_finished_at: UtcDatetime | None
    last_status: SyncStatus | None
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
    """When the last completed Mattermost sync ran, and how it ended.

    The most recent *finished* run only: when it started and finished, whether
    it succeeded, and the error it left behind. All null before the first run
    completes. A sync that is in flight does not show up here, so poll until
    `last_finished_at` moves.
    """
    mm_log = await _latest_log(session, user.id, SyncProvider.MATTERMOST)
    return SyncStatusResponse(
        mattermost=SyncStatusEntry(
            provider=SyncProvider.MATTERMOST,
            last_started_at=mm_log.started_at if mm_log else None,
            last_finished_at=mm_log.finished_at if mm_log else None,
            last_status=mm_log.status if mm_log else None,
            last_error=mm_log.error_message if mm_log else None,
        ),
    )


@router.post("/{provider}")
async def trigger_sync(
    provider: str,
    background: BackgroundTasks,
    user: Annotated[User, Depends(require_user)],
) -> dict:
    """Queue a sync of every linked server for this account.

    Answers as soon as the work is queued, not when it is done: the sync itself
    runs in the background, so watch `/api/sync/status` for the outcome.
    `provider` has to be `mattermost`; anything else is 400.
    """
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
    """Queue a sync of one linked server, rather than all of them.

    Same contract as `POST /api/sync/{provider}`: queued, not done. 404 when
    the server is not yours.
    """
    account = await account_service.get_account_by_id(session, user.id, account_id)
    if account is None:
        raise HTTPException(status_code=404, detail="account not found")
    from ..sync_runner import trigger_account_sync

    background.add_task(trigger_account_sync, user.id, account_id)
    return {"triggered": True, "account_id": account_id}
