"""Pydantic schemas for Card endpoints."""

from datetime import UTC, datetime
from typing import Any, Literal

from pydantic import BaseModel, Field

from ..models import Card
from ._types import UtcDatetime

CardTrackLiteral = Literal["inbox", "reading_list"]


class CardRead(BaseModel):
    id: str
    account_id: str | None
    source: Literal["mattermost"]
    source_id: str
    track: CardTrackLiteral
    position: int
    started_at: UtcDatetime | None
    completed_at: UtcDatetime | None
    bubble_up_at: UtcDatetime | None
    # Computed in from_card (bubble_up_at vs server-now); not a stored column.
    is_bubbled: bool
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

    @classmethod
    def from_card(cls, card: Card, now: datetime | None = None) -> "CardRead":
        # SQLite drops tzinfo on read; reattach UTC before comparing.
        ref_now = now if now is not None else datetime.now(UTC)
        bubble_at = card.bubble_up_at
        if bubble_at is not None and bubble_at.tzinfo is None:
            bubble_at = bubble_at.replace(tzinfo=UTC)
        return cls.model_validate(
            {
                **{k: getattr(card, k) for k in cls.model_fields if k != "is_bubbled"},
                "is_bubbled": bool(bubble_at is not None and bubble_at > ref_now),
            },
        )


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
