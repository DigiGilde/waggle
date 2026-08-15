"""Card - central entity, polymorphic via `source` + `source_data` JSON."""

from datetime import datetime
from enum import StrEnum
from typing import Any

from sqlalchemy import (
    JSON,
    DateTime,
    Index,
    Integer,
    String,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from ..crypto import CARD_CONTENT_DOMAIN
from .base import (
    AccountFk,
    Base,
    EncryptedJSON,
    EncryptedText,
    UserFk,
    UuidPk,
    enum_column,
    utcnow,
)


class CardSource(StrEnum):
    MATTERMOST = "mattermost"


class CardTrack(StrEnum):
    INBOX = "inbox"
    READING_LIST = "reading_list"


class CardCleanupStatus(StrEnum):
    NOT_APPLICABLE = "not_applicable"
    PENDING = "pending"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"


class Card(Base):
    __tablename__ = "cards"
    __table_args__ = (
        UniqueConstraint("source", "account_id", "source_id", name="ux_cards_source_account"),
        # FK target for outgoing_posts(card_id, user_id): an outgoing post's card
        # belongs to that post's owner. `id` is already the PK, so this constraint
        # adds no restriction - it exists only so a composite FK can reference it.
        UniqueConstraint("id", "user_id", name="ux_cards_id_user"),
        Index("ix_cards_user_track_position", "user_id", "track", "position"),
    )

    id: Mapped[UuidPk]
    user_id: Mapped[UserFk]
    # The server-instance this card was saved from. Nullable only so the
    # additive migration can backfill legacy rows; sync always sets it.
    account_id: Mapped[AccountFk | None]
    # Plain string, not enum_column: CardSource is expected to grow beyond
    # "mattermost", and a CHECK would block a value the enum doesn't list yet.
    source: Mapped[str] = mapped_column(String(16), nullable=False)
    source_id: Mapped[str] = mapped_column(String(256), nullable=False)
    track: Mapped[CardTrack] = mapped_column(
        enum_column(CardTrack, name="ck_cards_track", length=16),
        nullable=False,
        default=CardTrack.INBOX,
    )
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=100)
    # Timestamps that drive section placement (all nullable = not yet in that state).
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    bubble_up_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    viewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # JSON snapshot of (track, started_at, completed_at) taken before setting
    # completed_at so cancel_cleanup can restore. Replaces the old previous_status string.
    cleanup_undo_state: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    cleanup_status: Mapped[CardCleanupStatus] = mapped_column(
        enum_column(CardCleanupStatus, name="ck_cards_cleanup_status", length=16),
        nullable=False,
        default=CardCleanupStatus.NOT_APPLICABLE,
    )
    cleanup_attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    cleanup_last_error: Mapped[str | None] = mapped_column(String(500), nullable=True)
    cleanup_last_attempt_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    cleanup_scheduled_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    # Encrypted at rest (waggle-cardcontent-v1): notes are content outright,
    # and the refs still name a channel and a post - a DB dump or backup must
    # not read as plaintext.
    source_data: Mapped[dict[str, Any]] = mapped_column(
        EncryptedJSON(CARD_CONTENT_DOMAIN), nullable=False, default=dict
    )
    notes: Mapped[str] = mapped_column(
        EncryptedText(CARD_CONTENT_DOMAIN), nullable=False, default=""
    )
    thread_root_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )

    @property
    def stage(self) -> str:
        """Derived human-readable stage label. For logging/debug only, not persisted."""
        if self.completed_at is not None:
            return "voltooid" if self.track == CardTrack.INBOX else "gelezen"
        if self.bubble_up_at is not None and self.bubble_up_at > utcnow():
            return "bubble-up"
        if self.track == CardTrack.READING_LIST:
            return "ongelezen"
        if self.started_at is not None:
            return "doe-nu"
        if self.viewed_at is None:
            return "nieuw"
        return "backlog"
