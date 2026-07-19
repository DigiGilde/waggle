"""Settings endpoints."""

from typing import Annotated, Literal, cast

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from ..models import SettingsRow, User
from ..schemas.settings import HintSeenRequest, SettingsPatch, SettingsRead
from ..services import settings_service
from .deps import db_session, require_user

_Theme = Literal["system", "light", "dark"]

router = APIRouter(prefix="/api/settings", tags=["settings"])

# Only mounted when WAGGLE_DEV_SYNTHETIC_AUTH=1 (see create_app).
dev_router = APIRouter(prefix="/api/settings", tags=["dev"], include_in_schema=False)


def _to_read(row: SettingsRow) -> SettingsRead:
    return SettingsRead(
        sync_interval_seconds=row.sync_interval_seconds,
        theme=cast(_Theme, row.theme),
        open_links_in_desktop_app=row.open_links_in_desktop_app,
        hints_seen=row.hints_seen,
    )


@router.get("")
async def read_settings(
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> SettingsRead:
    row = await settings_service.get_settings_row(session, user.id)
    await session.commit()
    return _to_read(row)


@router.post("/hints-seen")
async def mark_hint_seen(
    body: HintSeenRequest,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> SettingsRead:
    if body.key not in settings_service.KNOWN_HINT_KEYS:
        raise HTTPException(status_code=422, detail="Unknown hint key")
    row = await settings_service.mark_hint_seen(session, user.id, body.key)
    await session.commit()
    return _to_read(row)


@dev_router.post("/hints-reset")
async def reset_hints(
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> SettingsRead:
    """Dev-only: clear all seen one-time hints so they show again."""
    row = await settings_service.reset_hints_seen(session, user.id)
    await session.commit()
    return _to_read(row)


@router.put("")
async def update_settings(
    body: SettingsPatch,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> SettingsRead:
    row = await settings_service.update_settings(
        session,
        user.id,
        body.sync_interval_seconds,
        body.theme,
        body.open_links_in_desktop_app,
    )
    await session.commit()
    return _to_read(row)
