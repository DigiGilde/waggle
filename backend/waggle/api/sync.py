"""Sync endpoints: triggers and status."""

import uuid
from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..models import ConnectedAccount, SyncLog, User
from ..models.account import AccountProvider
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


async def _latest_failure(
    session: AsyncSession, user_id: uuid.UUID, provider: SyncProvider
) -> SyncLog | None:
    """The newest failed run of a server that is still linked."""
    q = (
        select(SyncLog)
        .where(
            SyncLog.user_id == user_id,
            SyncLog.provider == provider,
            SyncLog.status == SyncStatus.ERROR,
            SyncLog.account_id.is_not(None),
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

    Only failed runs are logged. After a success `last_finished_at` is the
    moment a linked server last answered, `last_started_at` is null and there
    is no error; linking a server counts as well. All null while nothing has
    been linked. A sync that is in flight does not show up here, so poll until
    `last_finished_at` moves.
    """
    succeeded_at = (
        await session.execute(
            select(func.max(ConnectedAccount.last_verified_at)).where(
                ConnectedAccount.user_id == user.id,
                ConnectedAccount.provider == AccountProvider.MATTERMOST,
            )
        )
    ).scalar_one()
    failure = await _latest_failure(session, user.id, SyncProvider.MATTERMOST)
    entry = SyncStatusEntry(
        provider=SyncProvider.MATTERMOST,
        last_started_at=None,
        last_finished_at=succeeded_at,
        last_status=SyncStatus.SUCCESS if succeeded_at else None,
        last_error=None,
    )
    if (
        failure is not None
        and failure.finished_at is not None
        and (succeeded_at is None or failure.finished_at >= succeeded_at)
    ):
        entry = SyncStatusEntry(
            provider=SyncProvider.MATTERMOST,
            last_started_at=failure.started_at,
            last_finished_at=failure.finished_at,
            last_status=SyncStatus.ERROR,
            last_error=failure.error_message,
        )
    return SyncStatusResponse(mattermost=entry)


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
