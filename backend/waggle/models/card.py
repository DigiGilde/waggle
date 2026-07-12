"""Card - central entity, polymorphic via `source` + `source_data` JSON."""

from datetime import datetime
from typing import Any

from sqlalchemy import JSON, DateTime, ForeignKey, Index, Integer, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, new_uuid, utcnow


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

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    user_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # The server-instance this card was saved from. Nullable only so the
    # additive migration can backfill legacy rows; sync always sets it.
    account_id: Mapped[str | None] = mapped_column(
        String(36),
        ForeignKey("connected_accounts.id", ondelete="CASCADE"),
        nullable=True,
        index=True,
    )
    source: Mapped[str] = mapped_column(String(16), nullable=False)
    source_id: Mapped[str] = mapped_column(String(256), nullable=False)
    # track: 'inbox' | 'reading_list' — which list the card lives on.
    track: Mapped[str] = mapped_column(String(16), nullable=False, default="inbox")
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=100)
    # Timestamps that drive section placement (all nullable = not yet in that state).
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    bubble_up_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    viewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # JSON snapshot of (track, started_at, completed_at) taken before setting
    # completed_at so cancel_cleanup can restore. Replaces the old previous_status string.
    cleanup_undo_state: Mapped[str | None] = mapped_column(String, nullable=True)
    cleanup_status: Mapped[str] = mapped_column(
        String(16), nullable=False, default="not_applicable"
    )
    cleanup_attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    cleanup_last_error: Mapped[str | None] = mapped_column(String(500), nullable=True)
    cleanup_last_attempt_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    cleanup_scheduled_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    source_data: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    notes: Mapped[str] = mapped_column(String, nullable=False, default="")
    thread_root_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )

    @property
    def stage(self) -> str:
        """Derived human-readable stage label. For logging/debug only — not persisted."""
        if self.completed_at is not None:
            return "voltooid" if self.track == "inbox" else "gelezen"
        if self.bubble_up_at is not None:
            from datetime import UTC

            now = utcnow()
            bua = self.bubble_up_at
            if bua.tzinfo is None:
                bua = bua.replace(tzinfo=UTC)
            if bua > now:
                return "bubble-up"
        if self.track == "reading_list":
            return "ongelezen"
        if self.started_at is not None:
            return "doe-nu"
        if self.viewed_at is None:
            return "nieuw"
        return "backlog"


VALID_SOURCES = frozenset({"mattermost"})
VALID_TRACKS = frozenset({"inbox", "reading_list"})
VALID_CLEANUP_STATUSES = frozenset({"not_applicable", "pending", "running", "succeeded", "failed"})
