"""Settings service."""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..models import SettingsRow
from ..models.base import utcnow


async def get_settings_row(session: AsyncSession, user_id: str) -> SettingsRow:
    """Fetch this user's settings row, creating with defaults if absent."""
    row = (
        await session.execute(select(SettingsRow).where(SettingsRow.user_id == user_id))
    ).scalar_one_or_none()
    if row is None:
        row = SettingsRow(user_id=user_id)
        session.add(row)
        await session.flush()
    return row


async def update_settings(
    session: AsyncSession,
    user_id: str,
    sync_interval_seconds: int | None = None,
    theme: str | None = None,
    open_links_in_desktop_app: bool | None = None,
) -> SettingsRow:
    row = await get_settings_row(session, user_id)
    if sync_interval_seconds is not None:
        row.sync_interval_seconds = sync_interval_seconds
    if theme is not None:
        row.theme = theme
    if open_links_in_desktop_app is not None:
        row.open_links_in_desktop_app = open_links_in_desktop_app
    row.updated_at = utcnow()
    await session.flush()
    return row
