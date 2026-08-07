"""Pydantic schemas for Settings endpoints."""

from typing import Literal

from pydantic import BaseModel, Field

from ..models.settings import Theme

# The fixed set of retention periods. None means: do not clean up. Kept as a
# hand-written Literal, not derived from models.settings.RETENTION_DAYS: ty
# rejects unpacking or indexing a tuple constant into a Literal's type
# arguments. test_settings_schema.py asserts the two stay equal.
RetentionDays = Literal[30, 90, 180, 365]


class SettingsRead(BaseModel):
    sync_interval_seconds: int
    theme: Theme
    open_links_in_desktop_app: bool
    hints_seen: list[str]
    retention_finished_posts_days: RetentionDays | None
    retention_completed_cards_days: RetentionDays | None


class SettingsPatch(BaseModel):
    sync_interval_seconds: int | None = Field(default=None, ge=60, le=3600)
    theme: Theme | None = None
    open_links_in_desktop_app: bool | None = None
    # None is "switch off", so "not supplied" is read from model_fields_set
    # in the route rather than from the value.
    retention_finished_posts_days: RetentionDays | None = None
    retention_completed_cards_days: RetentionDays | None = None


class HintSeenRequest(BaseModel):
    key: str
