"""Pydantic schemas for the export/import bundle format.

Two bundle variants discriminated by the top-level `encrypted` field:
- PlainBundle: full data inline (format_version=1)
- EncryptedBundle: ciphertext + nonce fields with AES-256-GCM-encrypted plain bundle

Records inside the bundle use extra="ignore" for forward-compatibility:
unknown fields in card or settings records are silently dropped. Top-level
and BundleData use extra="forbid" so a typo in the wrapper surfaces as a
400 error.
"""

import uuid
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from ..models.card import CardSource, CardTrack
from ..models.outgoing_post import ChannelType, OutgoingDestination, OutgoingState
from ..models.settings import Theme
from ..models.triage_rule import TriagePriority, TriageScope
from ._types import UtcDatetime
from .card import CardSourceData


class CardRecord(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: uuid.UUID
    source: CardSource
    source_id: str

    track: CardTrack
    started_at: UtcDatetime | None = None
    completed_at: UtcDatetime | None = None

    position: int = Field(ge=0, le=2_000_000)
    bubble_up_at: UtcDatetime | None = None
    viewed_at: UtcDatetime | None = None
    # Same model as CardRead: export reads the same rows, and on the import
    # side it stops a bundle writing a shape that CardRead would then have to
    # serialise, turning a read-time 500 into a 400 on the bundle.
    source_data: CardSourceData = Field(default_factory=CardSourceData)
    notes: str = ""
    created_at: UtcDatetime
    updated_at: UtcDatetime

    @field_validator("track", mode="before")
    @classmethod
    def _accept_the_pre_todo_track(cls, v: object) -> object:
        # Bundles exported before the inbox -> todo rename.
        return "todo" if v == "inbox" else v


class SettingsRecord(BaseModel):
    model_config = ConfigDict(extra="ignore")

    sync_interval_seconds: int = Field(ge=60, le=3600)
    theme: Theme
    open_links_in_desktop_app: bool
    # Default True matches the column default, so a bundle exported before this
    # field existed imports as "shortcuts on" rather than silently off.
    shortcuts_enabled: bool = True
    group_unread_by_team: bool = False
    spellcheck_enabled: bool = True


class OutgoingPostRecord(BaseModel):
    """Portable representation of a draft or scheduled MM reply.

    Excluded fields (runtime/cache/binary):
      sent_at, sent_post_id, sending_attempts, last_error, last_attempt_at,
      idempotency_key, thread_baseline, files, cancellation_reason,
      cancellation_detail.

    files is excluded because physical attachments live under
    WAGGLE_DATA_DIR/outgoing-files/{outgoing_id}/ and would bloat the bundle.
    """

    model_config = ConfigDict(extra="ignore")

    id: uuid.UUID
    # None for a new message. Without the channel_* fields below, an imported
    # new-message row would violate the outgoing_posts CheckConstraint. The lengths
    # mirror the columns so an over-length value fails validation with a clean 400
    # instead of a Postgres DataError 500.
    card_id: uuid.UUID | None = None
    # Default THREAD so a bundle exported before this field existed (a card-bound
    # row had no other destination) imports unchanged.
    destination: OutgoingDestination = OutgoingDestination.THREAD
    # The thread a card-less reply belongs to. Without it an imported Postvak
    # reply would fire as a loose channel message.
    root_id: str | None = Field(default=None, max_length=64)
    channel_id: str | None = Field(default=None, max_length=64)
    channel_type: ChannelType | None = None
    channel_display_name: str | None = Field(default=None, max_length=255)
    team_display_name: str | None = Field(default=None, max_length=255)
    # A new-message draft may target a person before a DM channel exists (dm_* is
    # only ever set on drafts), or have no target at all (compose-first flow).
    # Optional with None defaults, so format_version stays 1: older bundles
    # parse fine and older importers ignore the extra fields.
    dm_user_id: str | None = Field(default=None, max_length=64)
    dm_display_name: str | None = Field(default=None, max_length=255)
    state: OutgoingState
    content: str = ""
    scheduled_at: UtcDatetime | None = None
    sequence: int = 0
    abort_on_thread_change: bool = False
    mark_card_done_on_send: bool = False
    created_at: UtcDatetime
    updated_at: UtcDatetime

    @field_validator("state")
    @classmethod
    def _reject_sending(cls, v: OutgoingState) -> OutgoingState:
        # An export never carries a post mid-send.
        if v == OutgoingState.SENDING:
            raise ValueError("een bericht dat nog verzonden wordt hoort niet in een bundel")
        return v


class TriageRuleRecord(BaseModel):
    """One Postvak override. `account_id` is deliberately absent: bundles carry
    no connected accounts, so an imported rule routes through the user's single
    Mattermost server exactly as an imported card does."""

    model_config = ConfigDict(extra="ignore")

    scope: TriageScope
    # A Mattermost channel or team id.
    scope_id: str = Field(max_length=26)
    priority: TriagePriority


class BundleData(BaseModel):
    model_config = ConfigDict(extra="forbid")

    cards: list[CardRecord]
    settings: SettingsRecord
    # default_factory=list keeps older bundles (without outgoing_posts) parseable.
    outgoing_posts: list[OutgoingPostRecord] = Field(default_factory=list)
    # Same reason: a bundle exported before triage overrides existed carries none.
    triage_rules: list[TriageRuleRecord] = Field(default_factory=list)


class PlainBundle(BaseModel):
    model_config = ConfigDict(extra="forbid")

    format_version: Literal[1]
    exported_at: UtcDatetime
    data: BundleData
    encrypted: Literal[False] = False  # discriminator value


class EncryptedBundle(BaseModel):
    model_config = ConfigDict(extra="forbid")

    format_version: Literal[1]
    encrypted: Literal[True]
    cipher: Literal["aes-256-gcm"]
    nonce: str  # URL-safe base64 of 12-byte AES-GCM nonce
    ciphertext: str  # URL-safe base64 of (ciphertext + 16-byte authentication tag)


Bundle = Annotated[
    PlainBundle | EncryptedBundle,
    Field(discriminator="encrypted"),
]


class ImportRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mode: Literal["replace", "merge"]
    bundle: Bundle
    recovery_key: str | None = None
    apply_settings: list[str] = Field(default_factory=list)

    @field_validator("bundle", mode="before")
    @classmethod
    def _coerce_encrypted_default(cls, v: Any) -> Any:
        """If the incoming dict has no `encrypted` field, default it to False
        so the discriminated union resolves to PlainBundle."""
        if isinstance(v, dict) and "encrypted" not in v:
            return dict(v, encrypted=False)
        return v


class SettingsDiffEntry(BaseModel):
    key: str
    current: Any
    in_bundle: Any


class CardCounts(BaseModel):
    added: int
    skipped_existing: int


class OutgoingStateCounts(BaseModel):
    added: int
    skipped_existing: int  # id already in DB (re-import dedup)
    schedule_expired: int = 0  # only meaningful for scheduled; 0 for drafts


class ReplacedCounts(BaseModel):
    cards: int
    drafts: int
    scheduled: int
    notes: int  # count of existing cards where notes != ""
    settings: int


class ImportResponse(BaseModel):
    dry_run: bool
    mode: Literal["replace", "merge"]
    cards: CardCounts
    drafts: OutgoingStateCounts
    scheduled: OutgoingStateCounts
    notes: int  # count of bundle cards where notes != ""
    settings_diff: list[SettingsDiffEntry]
    settings_applied: list[str]
    replaced_existing: ReplacedCounts | None


class ExportRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    encrypt: bool = False


class ExportResponse(BaseModel):
    filename: str
    bundle: dict[str, Any]
    recovery_key: str | None = None
