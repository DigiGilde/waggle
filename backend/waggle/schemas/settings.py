"""Pydantic schemas for Settings endpoints."""

from typing import Literal

from pydantic import BaseModel, Field


class SettingsRead(BaseModel):
    sync_interval_seconds: int
    theme: Literal["system", "light", "dark"]
    open_links_in_desktop_app: bool
    hints_seen: list[str]


class SettingsPatch(BaseModel):
    sync_interval_seconds: int | None = Field(default=None, ge=60, le=3600)
    theme: Literal["system", "light", "dark"] | None = None
    open_links_in_desktop_app: bool | None = None


class HintSeenRequest(BaseModel):
    key: str
