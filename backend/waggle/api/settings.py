"""Settings endpoints."""

from typing import Annotated, Literal, cast

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from ..models import User
from ..schemas.settings import SettingsPatch, SettingsRead
from ..services import settings_service
from .deps import db_session, require_user

_Theme = Literal["system", "light", "dark"]

router = APIRouter(prefix="/api/settings", tags=["settings"])


@router.get("")
async def read_settings(
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> SettingsRead:
    row = await settings_service.get_settings_row(session, user.id)
    await session.commit()
    return SettingsRead(
        sync_interval_seconds=row.sync_interval_seconds,
        theme=cast(_Theme, row.theme),
        open_links_in_desktop_app=row.open_links_in_desktop_app,
    )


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
    return SettingsRead(
        sync_interval_seconds=row.sync_interval_seconds,
        theme=cast(_Theme, row.theme),
        open_links_in_desktop_app=row.open_links_in_desktop_app,
    )
