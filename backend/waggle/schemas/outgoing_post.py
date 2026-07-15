"""Pydantic schemas for drafts, scheduled posts, and outgoing files."""

from typing import Literal

from pydantic import BaseModel, Field

from ._types import UtcDatetime

OutgoingState = Literal["draft", "scheduled", "sending", "sent", "cancelled", "failed"]


class OutgoingFileRef(BaseModel):
    """A file uploaded to local storage, referenced by ref-uuid.

    `mm_file_id` is set server-side after MM upload-on-send; not exposed to
    the client (it isn't useful before send).
    """

    ref: str
    name: str
    mime: str
    size: int


class OutgoingFileUpload(BaseModel):
    """Response body of POST /api/outgoing-files."""

    ref: str
    name: str
    mime: str
    size: int


class DraftRead(BaseModel):
    card_id: str
    content: str
    files: list[OutgoingFileRef]
    updated_at: UtcDatetime


class DraftWrite(BaseModel):
    content: str = Field(default="", max_length=200_000)
    # None means "leave the attachments as they are". An omitted list must never read
    # as "clear them": upsert_draft deletes omitted refs from disk, so a keystroke-save
    # that forgot the list would wipe a bijlage the user is still writing with. Sending
    # [] to clear is explicit and deliberate.
    file_refs: list[str] | None = Field(default=None, max_length=5)


class ScheduledPostRead(BaseModel):
    id: str
    card_id: str | None
    channel_id: str | None = None
    channel_type: str | None = None
    channel_display_name: str | None = None
    team_display_name: str | None = None
    state: OutgoingState
    content: str
    scheduled_at: UtcDatetime | None
    sequence: int
    abort_on_thread_change: bool
    mark_card_done_on_send: bool
    cancellation_reason: str | None
    cancellation_detail: str | None
    files: list[OutgoingFileRef]
    sent_post_id: str | None
    sending_attempts: int
    last_error: str | None
    last_attempt_at: UtcDatetime | None
    created_at: UtcDatetime
    updated_at: UtcDatetime


class ScheduledPostCreate(BaseModel):
    content: str = Field(default="", max_length=200_000)
    scheduled_at: UtcDatetime
    abort_on_thread_change: bool = False
    mark_card_done_on_send: bool = False
    file_refs: list[str] = Field(default_factory=list, max_length=5)
    sequence: int = Field(default=0, ge=0)
    idempotency_key: str | None = Field(default=None, max_length=64)


class ScheduledPostPatch(BaseModel):
    content: str | None = Field(default=None, max_length=200_000)
    scheduled_at: UtcDatetime | None = None
    sequence: int | None = Field(default=None, ge=0)
    file_refs: list[str] | None = Field(default=None, max_length=5)
    abort_on_thread_change: bool | None = None


class ScheduledPostList(BaseModel):
    items: list[ScheduledPostRead]


class WipeDoneResponse(BaseModel):
    deleted: int
