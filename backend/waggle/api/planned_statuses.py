"""The custom status in Mattermost: what is set now, and what is planned.

Every `detail` that is not a 404 or 422 is Dutch: the Status page renders it
verbatim.
"""

from __future__ import annotations

import asyncio
import contextlib
import time
import uuid
from collections.abc import AsyncGenerator
from datetime import datetime
from typing import Annotated

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import Settings
from ..integrations.mattermost import (
    MattermostError,
    MattermostTokenInvalidError,
    MMCustomStatus,
)
from ..mm_errors import RECONNECT_REQUIRED_DETAIL, refuse_dry_run
from ..models import ConnectedAccount, PlannedStatus, User
from ..models.account import AccountProvider, AccountStatus
from ..models.base import utcnow
from ..models.planned_status import PlannedStatusState
from ..schemas.planned_status import (
    CurrentStatus,
    CurrentStatusList,
    CustomStatus,
    PlannedStatusCreate,
    PlannedStatusFields,
    PlannedStatusList,
    PlannedStatusRead,
)
from ..services import account_service
from ..services import planned_status_service as service
from .auth import limiter
from .deps import db_session, require_user, settings_dep
from .mm_shared import map_mm_errors
from .rate_limits import RATE_LIMITED

router = APIRouter(tags=["statuses"])


@contextlib.asynccontextmanager
async def map_status_errors() -> AsyncGenerator[None]:
    """`map_mm_errors`, with a refusal worded for a status rather than a message."""
    async with map_mm_errors():
        try:
            yield
        except MattermostTokenInvalidError:
            raise
        except (MattermostError, httpx.HTTPError) as exc:
            detail = service.permanent_detail(exc)
            if detail is None:
                raise HTTPException(status_code=502, detail=service.UNANSWERED_DETAIL) from None
            raise HTTPException(status_code=400, detail=detail) from None


def _serialize(row: PlannedStatus, account: ConnectedAccount) -> PlannedStatusRead:
    waiting = None
    if row.state is PlannedStatusState.SCHEDULED:
        if account.status != AccountStatus.OK:
            waiting = "reconnect"
        elif row.attempts:
            waiting = "retry"
    return PlannedStatusRead(
        id=row.id,
        account_id=row.account_id,
        emoji=row.emoji,
        text=row.text,
        starts_at=row.starts_at,
        ends_at=row.ends_at,
        state=row.state,
        waiting_for=waiting,
        failure_detail=row.failure_detail,
    )


def _period(body: PlannedStatusFields) -> tuple[datetime, datetime | None]:
    now = utcnow()
    start = max(body.starts_at, now) if body.starts_at else now
    return start, body.ends_at


def _conflict(detail: str) -> HTTPException:
    return HTTPException(status_code=409, detail=detail)


async def _account_or_404(
    session: AsyncSession, user_id: uuid.UUID, account_id: uuid.UUID
) -> ConnectedAccount:
    account = await account_service.get_account_by_id(session, user_id, account_id)
    if account is None:
        raise HTTPException(status_code=404, detail="account not found")
    return account


async def _lock(session: AsyncSession, account_id: uuid.UUID) -> None:
    try:
        await service.lock_account(session, account_id)
    except service.StatusConflictError as exc:
        raise _conflict(str(exc)) from None


async def _locked_row(
    session: AsyncSession, user_id: uuid.UUID, status_id: uuid.UUID
) -> tuple[PlannedStatus, ConnectedAccount]:
    row = await service.get_row(session, user_id, status_id)
    if row is not None:
        await _lock(session, row.account_id)
        row = await service.get_row(session, user_id, status_id)
    if row is None:
        raise HTTPException(status_code=404, detail="planned status not found")
    return row, await _account_or_404(session, user_id, row.account_id)


@router.get("/planned-statuses")
async def list_planned_statuses(
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
) -> PlannedStatusList:
    """The planned statuses, soonest first, with the one running now and any that failed.

    A status that has ended goes once Waggle has cleared it in Mattermost, which
    waits while the server cannot be reached. Whether an `active` one is still what
    Mattermost shows is for `GET /api/custom-status` to say.
    """
    accounts = {a.id: a for a in await account_service.get_all_accounts(session, user.id)}
    rows = await service.list_rows(session, user.id)
    return PlannedStatusList(items=[_serialize(r, accounts[r.account_id]) for r in rows])


@router.post("/planned-statuses", status_code=201, responses=RATE_LIMITED)
@limiter.limit("60/minute")
async def create_planned_statuses(
    request: Request,
    body: PlannedStatusCreate,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> PlannedStatusList:
    """Plan a status on one or more linked servers, one row for each.

    All or nothing: a period that does not fit on one server plans nothing.
    Without `starts_at`, or with one that has passed, the status is set right
    away. Read `state` for how that went: `active`, `scheduled` when Mattermost
    did not answer (in time) and Waggle keeps trying, or `failed`.

    404 on an account that is not yours, 409 when the period overlaps another
    planned status on that server or the servers answer too slowly, 503 for a
    status that starts now while the server runs with `WAGGLE_DRY_RUN=1`. Rate
    limit: 60/minute.
    """
    start, end = _period(body)
    due = start <= utcnow()
    if due:
        refuse_dry_run(settings)
    created: list[tuple[PlannedStatus, ConnectedAccount]] = []
    # Slow servers add up. Past this nothing is planned, and what is planned by
    # then but not set yet is for the runner.
    stop_at = time.monotonic() + service.REQUEST_SECONDS
    # Sorted, so two requests never wait for each other's lock.
    for account_id in sorted(set(body.account_ids)):
        if time.monotonic() >= stop_at:
            raise _conflict(service.SLOW_DETAIL)
        account = await _account_or_404(session, user.id, account_id)
        await _lock(session, account_id)
        try:
            await service.assert_room(session, account, start, end)
        except service.StatusConflictError as exc:
            raise _conflict(str(exc)) from None
        row = PlannedStatus(
            user_id=user.id,
            account_id=account_id,
            emoji=body.emoji,
            text=body.text,
            starts_at=start,
            ends_at=end,
            state=PlannedStatusState.SCHEDULED,
            attempts=0,
        )
        session.add(row)
        created.append((row, account))
    await session.flush()
    if due:
        for row, account in created:
            if time.monotonic() < stop_at:
                await service.apply(session, account, row)
            else:
                row.attempts = 1  # Reads as `retry`: due, and not set yet.
    await session.commit()
    return PlannedStatusList(items=[_serialize(r, a) for r, a in created])


@router.put("/planned-statuses/{status_id}", responses=RATE_LIMITED)
@limiter.limit("60/minute")
async def update_planned_status(
    request: Request,
    status_id: uuid.UUID,
    body: PlannedStatusFields,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> PlannedStatusRead:
    """Change a planned status. The body replaces every field.

    A failed one is planned again. For one that is running, send `starts_at` as
    it was: the change goes to Mattermost at once, unless the user has set
    something else there since, which answers 409 and leaves that alone. When
    Mattermost does not answer: 502, and the status stays as it was.

    Further as for planning one. Rate limit: 60/minute.
    """
    row, account = await _locked_row(session, user.id, status_id)
    if row.state is PlannedStatusState.ACTIVE:
        refuse_dry_run(settings)
        if body.starts_at != row.starts_at:
            raise _conflict(service.STARTED_DETAIL)
        await _update_running(session, account, row, body)
        await session.commit()
        return _serialize(row, account)

    start, end = _period(body)
    due = start <= utcnow()
    if due:
        refuse_dry_run(settings)
    try:
        await service.assert_room(session, account, start, end, exclude=row.id)
    except service.StatusConflictError as exc:
        raise _conflict(str(exc)) from None
    await service.take_back(session, account, row)
    row.emoji, row.text, row.starts_at, row.ends_at = body.emoji, body.text, start, end
    row.state = PlannedStatusState.SCHEDULED
    row.attempts = 0
    row.next_attempt_at = None
    row.failure_detail = None
    if due:
        await service.apply(session, account, row)
    await session.commit()
    return _serialize(row, account)


async def _update_running(
    session: AsyncSession, account: ConnectedAccount, row: PlannedStatus, body: PlannedStatusFields
) -> None:
    if account.status != AccountStatus.OK:
        raise _conflict(RECONNECT_REQUIRED_DETAIL)
    try:
        await service.assert_room(session, account, row.starts_at, body.ends_at, exclude=row.id)
    except service.StatusConflictError as exc:
        raise _conflict(str(exc)) from None
    async with map_status_errors():
        client = service.client_for(account)
        assert client is not None  # noqa: S101 - only None for an account that is not OK
        if not service.is_running(row, await client.get_custom_status()):
            await session.delete(row)
            await session.commit()
            raise _conflict(service.REPLACED_DETAIL)
        # A failure leaves the row as it was: that is what still shows, and what
        # its end compares with.
        await service.put_status(client, body.emoji, body.text)
    row.emoji, row.text, row.ends_at = body.emoji, body.text, body.ends_at
    row.attempts = 0
    row.next_attempt_at = None


@router.delete("/planned-statuses/{status_id}", status_code=204, responses=RATE_LIMITED)
@limiter.limit("60/minute")
async def delete_planned_status(
    request: Request,
    status_id: uuid.UUID,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
) -> None:
    """Cancel a planned status, or remove a failed one from the list. 204, no body.

    409 for one that is running: clear the status itself instead. Rate limit:
    60/minute.
    """
    row, account = await _locked_row(session, user.id, status_id)
    if row.state is PlannedStatusState.ACTIVE:
        raise _conflict(service.STARTED_DETAIL)
    await service.take_back(session, account, row)
    await session.delete(row)
    await session.commit()


@router.get("/custom-status", responses=RATE_LIMITED)
@limiter.limit("60/minute")
async def list_custom_statuses(
    request: Request,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
) -> CurrentStatusList:
    """The custom status each linked server shows right now, read live.

    One entry per server, also when it could not be read: `problem` then says
    why, and `status` says nothing. Rate limit: 60/minute.
    """
    accounts = await account_service.get_accounts_for_provider(
        session, user.id, AccountProvider.MATTERMOST
    )
    running = {
        r.account_id: r
        for r in await service.list_rows(session, user.id)
        if r.state is PlannedStatusState.ACTIVE
    }
    await session.commit()  # Gives the connection back before the slow part.
    items = await asyncio.gather(*(_current(a, running.get(a.id)) for a in accounts))
    for item in items:
        row = running.get(item.account_id)
        if row and item.problem is None and item.planned_status_id is None:
            await service.forget_replaced(session, row)
    await session.commit()
    return CurrentStatusList(items=list(items))


async def _current(account: ConnectedAccount, running: PlannedStatus | None) -> CurrentStatus:
    live: MMCustomStatus | None = None
    problem = None
    try:
        client = service.client_for(account)
        if client is None:
            problem = "reconnect"
        else:
            live = await client.get_custom_status()
    except MattermostTokenInvalidError:
        problem = "reconnect"
    except Exception:  # noqa: BLE001 - one unreadable server must not hide the others
        problem = "unreachable"
    ours = running if running and service.is_running(running, live) else None
    return CurrentStatus(
        account_id=account.id,
        status=CustomStatus(
            emoji=live.emoji,
            text=live.text,
            # Mattermost does not know the end of one of ours.
            expires_at=ours.ends_at if ours else live.expires_at,
        )
        if live
        else None,
        planned_status_id=ours.id if ours else None,
        problem=problem,
    )


@router.delete("/custom-status/{account_id}", status_code=204, responses=RATE_LIMITED)
@limiter.limit("60/minute")
async def clear_custom_status(
    request: Request,
    account_id: uuid.UUID,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> None:
    """Clear the status a server shows now, whoever set it. 204, no body.

    What is planned for later stays planned. 401 when the linked token no
    longer works, 502 when Mattermost cannot be reached, 503 while the server
    runs with `WAGGLE_DRY_RUN=1`. Rate limit: 60/minute.
    """
    refuse_dry_run(settings)
    account = await _account_or_404(session, user.id, account_id)
    if account.status != AccountStatus.OK:
        raise HTTPException(status_code=401, detail=RECONNECT_REQUIRED_DETAIL)
    await _lock(session, account_id)
    async with map_status_errors():
        client = service.client_for(account)
        assert client is not None  # noqa: S101 - only None for an account that is not OK
        await client.clear_custom_status()
    for row in await service.list_rows(session, user.id):
        if row.account_id == account_id and row.state is PlannedStatusState.ACTIVE:
            await session.delete(row)
    await session.commit()
