"""Pydantic schemas for Card endpoints."""

import uuid
from datetime import UTC, datetime

from pydantic import BaseModel, ConfigDict, Field

from ..models.card import Card, CardCleanupStatus, CardSource, CardTrack
from ._types import UtcDatetime


class CardAttachment(BaseModel):
    """One file on the Mattermost post, as snapshotted into source_data."""

    model_config = ConfigDict(extra="allow")

    id: str = ""
    name: str = ""
    mime_type: str = ""
    width: int | None = None
    height: int | None = None
    size: int | None = None
    # 'image' | 'pdf' | 'other', but left as str: an older row or an imported
    # bundle may carry a value this build does not know, and rejecting it here
    # would fail the whole response.
    kind: str = "other"


class CardSourceData(BaseModel):
    """The Mattermost payload cached on a card.

    Every field is optional with a default, and extras are kept. Rows synced
    before a field existed, and bundles that omit one, must still read back:
    a missing value is repaired to the default rather than rejected, because
    CardRead validates inside a list comprehension with no ValidationError
    handler behind it. extra="allow" is also required by auto_done_reason,
    which sync writes and card_service pops.
    """

    model_config = ConfigDict(extra="allow")

    post_id: str = ""
    channel_id: str = ""
    channel_name: str = ""
    channel_display_name: str = ""
    channel_type: str = ""
    # Empty for a DM or group channel that belongs to no team.
    team_name: str = ""
    permalink: str = ""
    author_id: str = ""
    author_username: str = ""
    author_display_name: str = ""
    # MM avatar version (last_picture_update ms), used as a `?v=` cache-bust.
    # 0 means no version, which is what rows synced before this field carry.
    author_avatar_version: int = 0
    message: str = ""
    # ISO 8601 as written by sync; kept as a string so an unparseable legacy
    # value reads back unchanged instead of failing the response.
    posted_at: str = ""
    thread_root_id: str | None = None
    reply_count: int = 0
    update_at_ms: int = 0
    # 'externally_unsaved' | 'externally_deleted' when sync auto-completed the
    # card. str for the same reason as CardAttachment.kind.
    auto_done_reason: str | None = None
    # A literal default, not default_factory: only that puts `"default": []`
    # in the schema, which is what makes the generated TypeScript treat the
    # field as always present. Pydantic copies the default per instance.
    attachments: list[CardAttachment] = []


class CardRead(BaseModel):
    id: uuid.UUID
    account_id: uuid.UUID | None
    source: CardSource
    source_id: str
    track: CardTrack
    position: int
    started_at: UtcDatetime | None
    completed_at: UtcDatetime | None
    bubble_up_at: UtcDatetime | None
    # Computed in from_card (bubble_up_at vs server-now); not a stored column.
    is_bubbled: bool
    viewed_at: UtcDatetime | None
    cleanup_status: CardCleanupStatus
    cleanup_attempts: int
    cleanup_last_error: str | None
    cleanup_last_attempt_at: UtcDatetime | None
    cleanup_scheduled_at: UtcDatetime | None
    source_data: CardSourceData
    notes: str
    created_at: UtcDatetime
    updated_at: UtcDatetime

    model_config = {"from_attributes": True}

    @classmethod
    def from_card(cls, card: Card, now: datetime | None = None) -> "CardRead":
        ref_now = now if now is not None else datetime.now(UTC)
        bubble_at = card.bubble_up_at
        return cls.model_validate(
            {
                **{k: getattr(card, k) for k in cls.model_fields if k != "is_bubbled"},
                "is_bubbled": bool(bubble_at is not None and bubble_at > ref_now),
            },
        )


class NotesUpdate(BaseModel):
    notes: str = Field(default="", max_length=50_000)


class CardPatch(BaseModel):
    track: CardTrack | None = None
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
