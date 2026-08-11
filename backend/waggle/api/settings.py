"""Settings endpoints."""

from typing import Annotated, cast

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from ..models import SettingsRow, User
from ..schemas.settings import HintSeenRequest, RetentionDays, SettingsPatch, SettingsRead
from ..services import settings_service
from .deps import db_session, require_user

router = APIRouter(prefix="/settings", tags=["settings"])

# Only mounted when WAGGLE_DEV_SYNTHETIC_AUTH=1 (see create_app).
dev_router = APIRouter(prefix="/settings", tags=["dev"], include_in_schema=False)


def _to_read(row: SettingsRow) -> SettingsRead:
    return SettingsRead(
        sync_interval_seconds=row.sync_interval_seconds,
        theme=row.theme,
        open_links_in_desktop_app=row.open_links_in_desktop_app,
        shortcuts_enabled=row.shortcuts_enabled,
        hints_seen=row.hints_seen,
        retention_finished_posts_days=cast(RetentionDays | None, row.retention_finished_posts_days),
        retention_completed_cards_days=cast(
            RetentionDays | None, row.retention_completed_cards_days
        ),
    )


@router.get("")
async def read_settings(
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> SettingsRead:
    """Every preference this account has, defaults filled in.

    The row is created on first read, so this never 404s and never answers an
    empty body.
    """
    row = await settings_service.get_settings_row(session, user.id)
    await session.commit()
    return _to_read(row)


@router.post("/hints-seen")
async def mark_hint_seen(
    body: HintSeenRequest,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> SettingsRead:
    """Record that a one-time hint has been shown, so it is not shown again.

    `key` has to be one of the hints the server knows about; anything else is
    422. Idempotent. Returns the whole settings row, seen hints included.
    """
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
    """Change preferences. A field left out of the body keeps its value.

    `sync_interval_seconds`, `theme` and `open_links_in_desktop_app` are plain
    values. The two retention fields take a number of days, or null for "never
    clean up"; sending either of them also marks the retention hint as seen,
    because choosing not to clean up is an answer too.

    Returns the whole settings row, not just what changed.
    """
    supplied = body.model_fields_set
    retention_supplied = bool(
        {"retention_finished_posts_days", "retention_completed_cards_days"} & supplied
    )
    row = await settings_service.update_settings(
        session,
        user.id,
        body.sync_interval_seconds,
        body.theme,
        body.open_links_in_desktop_app,
        body.shortcuts_enabled,
        retention_finished_posts_days=(
            body.retention_finished_posts_days
            if "retention_finished_posts_days" in supplied
            else settings_service.KEEP
        ),
        retention_completed_cards_days=(
            body.retention_completed_cards_days
            if "retention_completed_cards_days" in supplied
            else settings_service.KEEP
        ),
    )
    # Picking a period answers the intro banner, "Niet opruimen" included: that
    # leaves both columns null, which is otherwise the banner's own trigger.
    if retention_supplied:
        row = await settings_service.mark_hint_seen(
            session, user.id, settings_service.RETENTION_HINT_KEY
        )
    await session.commit()
    return _to_read(row)
