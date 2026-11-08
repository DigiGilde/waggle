"""Settings service."""

import uuid

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from ..models import SettingsRow
from ..models.base import utcnow
from ..models.settings import Theme

RETENTION_HINT_KEY = "hint.retention.v1"

KNOWN_HINT_KEYS = frozenset(
    {"hint.token.v1", "hint.inbox-tour.v1", "hint.postvak-tour.v1", RETENTION_HINT_KEY}
)


class _Keep:
    """Sentinel type: the caller did not supply this field.

    Needed because None is a meaningful value for the retention columns
    ("do not clean up"), so it cannot double as "leave unchanged".
    """


KEEP = _Keep()


async def get_settings_row(session: AsyncSession, user_id: uuid.UUID) -> SettingsRow:
    """Fetch this user's settings row, creating with defaults if absent."""
    query = select(SettingsRow).where(SettingsRow.user_id == user_id)
    row = (await session.execute(query)).scalar_one_or_none()
    if row is None:
        # Concurrent syncs of one user's accounts can both get here first.
        await session.execute(
            insert(SettingsRow)
            .values(user_id=user_id)
            .on_conflict_do_nothing(index_elements=[SettingsRow.user_id])
        )
        row = (await session.execute(query)).scalar_one()
    return row


async def update_settings(
    session: AsyncSession,
    user_id: uuid.UUID,
    sync_interval_seconds: int | None = None,
    theme: Theme | None = None,
    open_links_in_desktop_app: bool | None = None,
    shortcuts_enabled: bool | None = None,
    last_seen_release: str | None = None,
    group_unread_by_team: bool | None = None,
    spellcheck_enabled: bool | None = None,
    retention_finished_posts_days: int | _Keep | None = KEEP,
    retention_completed_cards_days: int | _Keep | None = KEEP,
) -> SettingsRow:
    row = await get_settings_row(session, user_id)
    if sync_interval_seconds is not None:
        row.sync_interval_seconds = sync_interval_seconds
    if theme is not None:
        row.theme = Theme(theme)
    if open_links_in_desktop_app is not None:
        row.open_links_in_desktop_app = open_links_in_desktop_app
    if shortcuts_enabled is not None:
        row.shortcuts_enabled = shortcuts_enabled
    if last_seen_release is not None:
        row.last_seen_release = last_seen_release
    if group_unread_by_team is not None:
        row.group_unread_by_team = group_unread_by_team
    if spellcheck_enabled is not None:
        row.spellcheck_enabled = spellcheck_enabled
    if not isinstance(retention_finished_posts_days, _Keep):
        row.retention_finished_posts_days = retention_finished_posts_days
    if not isinstance(retention_completed_cards_days, _Keep):
        row.retention_completed_cards_days = retention_completed_cards_days
    row.updated_at = utcnow()
    await session.flush()
    return row


async def mark_hint_seen(session: AsyncSession, user_id: uuid.UUID, key: str) -> SettingsRow:
    """Append `key` to the user's seen-hints list (idempotent). Reassign a new
    list so SQLAlchemy detects the JSON change."""
    if key not in KNOWN_HINT_KEYS:
        raise ValueError(f"Unknown hint key: {key}")
    row = await get_settings_row(session, user_id)
    if key not in row.hints_seen:
        row.hints_seen = [*row.hints_seen, key]
        row.updated_at = utcnow()
        await session.flush()
    return row


async def reset_hints_seen(session: AsyncSession, user_id: uuid.UUID) -> SettingsRow:
    """Clear the user's seen-hints list so every one-time hint shows again."""
    row = await get_settings_row(session, user_id)
    if row.hints_seen:
        row.hints_seen = []
        row.updated_at = utcnow()
        await session.flush()
    return row
