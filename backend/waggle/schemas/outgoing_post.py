"""Pydantic schemas for drafts, scheduled posts, and outgoing files."""

import uuid

from pydantic import BaseModel, ConfigDict, Field

from ..config import MAX_FILE_REFS  # the per-post file cap; single source in config.py
from ..models.outgoing_post import (
    CancellationReason,
    ChannelType,
    OutgoingDestination,
    OutgoingState,
)
from ._types import UtcDatetime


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
    # The outgoing-post id, used to reopen a specific new-message concept.
    id: uuid.UUID
    # None for a new-message draft; set for a reply draft on a card.
    card_id: uuid.UUID | None
    content: str
    files: list[OutgoingFileRef]
    updated_at: UtcDatetime
    # Where a new-message draft is headed, so the overview can show it;
    # all None for a card-attached reply draft.
    channel_type: ChannelType | None = None
    channel_display_name: str | None = None
    team_display_name: str | None = None
    dm_display_name: str | None = None
    account_id: uuid.UUID | None = None
    channel_id: str | None = None
    # Set on a card-less draft only when it is a Postvak reply to this thread.
    root_id: str | None = None


class DraftWrite(BaseModel):
    content: str = Field(default="", max_length=200_000)
    # None means "leave the attachments as they are". An omitted list must never read
    # as "clear them": upsert_draft deletes omitted refs from disk, so a keystroke-save
    # that forgot the list would wipe a bijlage the user is still writing with. Sending
    # [] to clear is explicit and deliberate.
    file_refs: list[str] | None = Field(default=None, max_length=MAX_FILE_REFS)


class DraftList(BaseModel):
    items: list[DraftRead]


class ScheduledPostRead(BaseModel):
    id: uuid.UUID
    card_id: uuid.UUID | None
    account_id: uuid.UUID | None = None
    channel_id: str | None = None
    channel_type: ChannelType | None = None
    channel_display_name: str | None = None
    team_display_name: str | None = None
    destination: OutgoingDestination = OutgoingDestination.THREAD
    # Set on a card-less reply only: the thread it goes into. It is what makes a
    # Postvak reply readable as a reply in the outbox rather than as a loose
    # channel message; `destination` answers the same question for a card row.
    root_id: str | None = None
    state: OutgoingState
    content: str
    scheduled_at: UtcDatetime | None
    editing_until: UtcDatetime | None = None
    sequence: int
    abort_on_thread_change: bool
    mark_card_done_on_send: bool
    cancellation_reason: CancellationReason | None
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
    file_refs: list[str] = Field(default_factory=list, max_length=MAX_FILE_REFS)
    sequence: int = Field(default=0, ge=0)
    idempotency_key: str | None = Field(default=None, max_length=64)
    destination: OutgoingDestination = OutgoingDestination.THREAD


class ScheduledPostPatch(BaseModel):
    content: str | None = Field(default=None, max_length=200_000)
    scheduled_at: UtcDatetime | None = None
    sequence: int | None = Field(default=None, ge=0)
    file_refs: list[str] | None = Field(default=None, max_length=MAX_FILE_REFS)
    abort_on_thread_change: bool | None = None


class ScheduledPostList(BaseModel):
    items: list[ScheduledPostRead]


class WipeDoneResponse(BaseModel):
    deleted: int


# ---------- New-message composer --------------------------------


class NewMessageDraftRead(BaseModel):
    """One new-message draft (a user may have several). Target is EITHER a channel
    (channel_id + denormalised names), OR a person (dm_user_id + dm_display_name),
    OR neither (compose-first). account_id is the chosen server, if any."""

    id: uuid.UUID
    content: str
    files: list[OutgoingFileRef]
    account_id: uuid.UUID | None
    channel_id: str | None
    channel_type: ChannelType | None
    channel_display_name: str | None
    team_display_name: str | None
    dm_user_id: str | None
    dm_display_name: str | None
    updated_at: UtcDatetime


class NewMessageDraftWrite(BaseModel):
    """Upsert the new-message draft. No target validation here - a draft may point
    at a person before a DM channel exists; validation happens at submit. `extra`
    is forbidden so a stray card-only flag is a loud 422, not a silent drop."""

    model_config = ConfigDict(extra="forbid")

    content: str = Field(default="", max_length=200_000)
    # PATCH-under-PUT: None leaves attachments untouched, [] clears them (see
    # DraftWrite). Omitting is the safety net, not the way to say "keep".
    file_refs: list[str] | None = Field(default=None, max_length=MAX_FILE_REFS)
    account_id: uuid.UUID | None = None
    channel_id: str | None = Field(default=None, max_length=64)
    channel_type: ChannelType | None = None
    channel_display_name: str | None = Field(default=None, max_length=255)
    team_display_name: str | None = Field(default=None, max_length=255)
    dm_user_id: str | None = Field(default=None, max_length=64)
    dm_display_name: str | None = Field(default=None, max_length=255)


class NewMessageScheduledCreate(BaseModel):
    """Create a new-message scheduled post. Exactly one of channel_id | dm_user_id
    must be set (validated in the endpoint for a clean 400). The card-only
    mark_card_done_on_send is rejected via extra."""

    model_config = ConfigDict(extra="forbid")

    account_id: uuid.UUID
    content: str = Field(default="", max_length=200_000)
    scheduled_at: UtcDatetime
    channel_id: str | None = Field(default=None, max_length=64)
    dm_user_id: str | None = Field(default=None, max_length=64)
    # Only a direct or group message is a conversation to watch; a channel ignores it.
    abort_on_thread_change: bool = False
    file_refs: list[str] = Field(default_factory=list, max_length=MAX_FILE_REFS)
    sequence: int = Field(default=0, ge=0)
    idempotency_key: str | None = Field(default=None, max_length=64)


class NewMessageCreate(BaseModel):
    """Send a new message immediately (no server row). Exactly one of
    channel_id | dm_user_id. There is no server row to dedupe against, so retry
    safety rides on `pending_post_id`: a client-generated id forwarded to
    Mattermost, which dedupes a repeat create (so a timeout-retry does not
    double-post)."""

    model_config = ConfigDict(extra="forbid")

    account_id: uuid.UUID
    content: str = Field(default="", max_length=200_000)
    channel_id: str | None = Field(default=None, max_length=64)
    dm_user_id: str | None = Field(default=None, max_length=64)
    file_refs: list[str] = Field(default_factory=list, max_length=MAX_FILE_REFS)
    pending_post_id: str | None = Field(default=None, max_length=64)


class MessageSentResponse(BaseModel):
    """Result of POST /api/messages - the created MM post's coordinates, so the
    client can offer 'open in Mattermost' / restore-on-failure."""

    post_id: str
    channel_id: str
