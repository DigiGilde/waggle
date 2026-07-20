"""OutgoingPost - outbox entry for drafts and scheduled MM replies.

State machine:
  draft -> scheduled -> sending -> sent
                      \\          \\-> failed (token expired, MM error)
                       \\-> cancelled (by user, or thread changed)
                       \\-> failed
"""

from datetime import datetime
from typing import Any

from sqlalchemy import (
    JSON,
    Boolean,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, new_uuid, utcnow

# State values
STATE_DRAFT = "draft"
STATE_SCHEDULED = "scheduled"
STATE_SENDING = "sending"
STATE_SENT = "sent"
STATE_CANCELLED = "cancelled"
STATE_FAILED = "failed"

VALID_STATES = frozenset(
    {STATE_DRAFT, STATE_SCHEDULED, STATE_SENDING, STATE_SENT, STATE_CANCELLED, STATE_FAILED}
)
TERMINAL_STATES = frozenset({STATE_SENT, STATE_CANCELLED, STATE_FAILED})

# Cancellation reasons
REASON_USER = "cancelled_by_user"
REASON_THREAD_CHANGED = "thread_changed"
REASON_TOKEN_EXPIRED = "token_expired"  # noqa: S105 - cancellation reason, not a credential
REASON_MM_FAILURE = "mm_failure"
REASON_SCHEDULE_EXPIRED = (
    "schedule_expired_during_import"  # scheduled_at in the past at import time
)


class OutgoingPost(Base):
    __tablename__ = "outgoing_posts"
    __table_args__ = (
        # Idempotency: dedupe POSTs with the same (card_id, idempotency_key).
        UniqueConstraint("card_id", "idempotency_key", name="ux_outgoing_idempotency"),
        # A row's card belongs to that row's owner, and so does the account whose
        # token sends it. The tick-loop runs outside the request path and has no
        # require_user guard rail; these constraints are the isolation. They also
        # subsume the single-column FKs on the columns themselves, which stay:
        # dropping the unnamed card_id one is extra SQLite batch-migration surface
        # for no behavioural gain (see revision d9126cb3b4d3).
        # NULL columns skip the check (MATCH SIMPLE), so a row without an account -
        # or, from the card-less message on, without a card - does not violate these.
        ForeignKeyConstraint(
            ["card_id", "user_id"],
            ["cards.id", "cards.user_id"],
            ondelete="CASCADE",
            name="fk_outgoing_card_user",
        ),
        ForeignKeyConstraint(
            ["account_id", "user_id"],
            ["connected_accounts.id", "connected_accounts.user_id"],
            ondelete="CASCADE",
            name="fk_outgoing_account_user",
        ),
        # Tick-loop scan: due rows by state.
        Index("ix_outgoing_due", "state", "scheduled_at", "sequence"),
        # Per-card pending lookup.
        Index("ix_outgoing_card_state", "card_id", "state"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    user_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    card_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("cards.id", ondelete="CASCADE"),
        nullable=False,
    )
    # The server-instance to send this post to. Nullable only so the
    # additive migration can backfill legacy rows from the parent card.
    account_id: Mapped[str | None] = mapped_column(
        String(36),
        ForeignKey("connected_accounts.id", ondelete="CASCADE"),
        nullable=True,
        index=True,
    )
    state: Mapped[str] = mapped_column(String(16), nullable=False, default=STATE_DRAFT)
    content: Mapped[str] = mapped_column(String, nullable=False, default="")
    # NULL for drafts; required when state >= scheduled.
    scheduled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Tie-break for multiple posts with identical scheduled_at on the same card.
    sequence: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    abort_on_thread_change: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    cancellation_reason: Mapped[str | None] = mapped_column(String(32), nullable=True)
    cancellation_detail: Mapped[str | None] = mapped_column(String(500), nullable=True)
    # Snapshot taken at scheduling time; compared to live thread on tick when
    # abort_on_thread_change is true. Shape: {root_post_id, root_update_at_ms,
    # reply_ids: [...], reply_update_at_ms: [...]}.
    thread_baseline: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    # List of {ref, name, mime, size, mm_file_id?}. Files live on local disk
    # under WAGGLE_DATA_DIR/outgoing-files/{outgoing_id}/{filename}; mm_file_id
    # is set after upload-on-send.
    files: Mapped[list[dict[str, Any]]] = mapped_column(JSON, nullable=False, default=list)
    sent_post_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # When true, the runner transitions the card to its 'completed' state
    # after a successful send: setting completed_at plus the standard
    # cleanup-tick-loop unsave. Branching lives in the runner.
    mark_card_done_on_send: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    sending_attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    last_error: Mapped[str | None] = mapped_column(String(500), nullable=True)
    last_attempt_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Frontend-generated UUID. Optional; required only for POST scheduled-posts
    # where retry-of-slow-fetch must dedupe. Drafts (PUT) don't need it.
    idempotency_key: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


# Partial unique index: at most one draft per card. Both SQLite and Postgres
# support WHERE-clauses on indices but expose them via dialect-specific kwargs.
Index(
    "ux_outgoing_one_draft_per_card",
    OutgoingPost.card_id,
    unique=True,
    sqlite_where=OutgoingPost.state == STATE_DRAFT,
    postgresql_where=OutgoingPost.state == STATE_DRAFT,
)
