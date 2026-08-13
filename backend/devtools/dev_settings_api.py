"""Dev-only settings route: clear the seen one-time hints.

Lives outside the `waggle` package, like the rest of `devtools`, so the shipped
image carries no route that resets a user's state for convenience. `create_app`
mounts it only when synthetic auth is on.
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from waggle.api.deps import db_session, require_user
from waggle.api.settings import to_read
from waggle.models import User
from waggle.schemas.settings import SettingsRead
from waggle.services import settings_service

router = APIRouter(prefix="/settings", tags=["dev"], include_in_schema=False)


@router.post("/hints-reset")
async def reset_hints(
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> SettingsRead:
    """Dev-only: clear all seen one-time hints so they show again."""
    row = await settings_service.reset_hints_seen(session, user.id)
    await session.commit()
    return to_read(row)
