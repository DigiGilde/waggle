"""Pydantic schemas for Card endpoints."""

from typing import Any, Literal

from pydantic import BaseModel, Field

from ._types import UtcDatetime

CardTrackLiteral = Literal["inbox", "reading_list"]


class CardRead(BaseModel):
    id: str
    source: Literal["mattermost"]
    source_id: str
    track: CardTrackLiteral
    position: int
    started_at: UtcDatetime | None
    completed_at: UtcDatetime | None
    bubble_up_at: UtcDatetime | None
    viewed_at: UtcDatetime | None
    cleanup_status: Literal["not_applicable", "pending", "running", "succeeded", "failed"]
    cleanup_attempts: int
    cleanup_last_error: str | None
    cleanup_last_attempt_at: UtcDatetime | None
    cleanup_scheduled_at: UtcDatetime | None
    source_data: dict[str, Any]
    notes: str
    created_at: UtcDatetime
    updated_at: UtcDatetime

    model_config = {"from_attributes": True}


class NotesUpdate(BaseModel):
    notes: str = Field(default="", max_length=50_000)


class CardPatch(BaseModel):
    track: CardTrackLiteral | None = None
    position: int | None = Field(default=None, ge=0, le=1_000_000_000)
    # started_at: explicit null -> clear; datetime -> set; absent -> unchanged.
    started_at: UtcDatetime | None = None
    # completed_at: explicit null -> clear; datetime -> set; absent -> unchanged.
    completed_at: UtcDatetime | None = None
    # bubble_up_at: explicit null -> clear; datetime -> set; absent -> unchanged.
    bubble_up_at: UtcDatetime | None = None
    # viewed_at: explicit null -> clear (resets to Nieuw); datetime -> set; absent -> unchanged.
    viewed_at: UtcDatetime | None = None


class CardList(BaseModel):
    items: list[CardRead]
    total: int
    has_more: bool
