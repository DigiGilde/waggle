"""Pydantic schemas for Settings endpoints."""

from pydantic import BaseModel, Field

from ..models.settings import RetentionDays, Theme


class SettingsRead(BaseModel):
    sync_interval_seconds: int
    theme: Theme
    open_links_in_desktop_app: bool
    shortcuts_enabled: bool
    group_unread_by_team: bool
    spellcheck_enabled: bool
    hints_seen: list[str]
    last_seen_release: str | None
    retention_finished_posts_days: RetentionDays | None
    retention_completed_cards_days: RetentionDays | None


class SettingsPatch(BaseModel):
    sync_interval_seconds: int | None = Field(default=None, ge=60, le=3600)
    theme: Theme | None = None
    open_links_in_desktop_app: bool | None = None
    shortcuts_enabled: bool | None = None
    group_unread_by_team: bool | None = None
    spellcheck_enabled: bool | None = None
    # A later release on the same day is YYYY.M.D.N (release-promote.sh).
    last_seen_release: str | None = Field(
        default=None, pattern=r"^\d{4}\.\d{1,2}\.\d{1,2}(\.\d+)?$"
    )
    # None is "switch off", so "not supplied" is read from model_fields_set
    # in the route rather than from the value.
    retention_finished_posts_days: RetentionDays | None = None
    retention_completed_cards_days: RetentionDays | None = None


class HintSeenRequest(BaseModel):
    key: str
