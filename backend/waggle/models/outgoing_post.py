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
    CheckConstraint,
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
        # Idempotency: dedupe POSTs with the same (user_id, idempotency_key). Keyed on
        # user_id, not card_id, so a card-less message (card_id IS NULL) still dedupes:
        # NULLs compare distinct in SQLite and Postgres, so a card_id-based key would
        # silently let a double-submit through.
        UniqueConstraint("user_id", "idempotency_key", name="ux_outgoing_idempotency"),
        # Only a row about to send (scheduled/sending) must have a target and a
        # route. A draft may have neither (compose-first flow), and a terminal row
        # (sent/cancelled/failed) never sends again - notably the import path inserts
        # an unroutable card-less row straight as `failed` (no account_id) so it shows
        # in Verzendproblemen; the spec's draft-only wording would make that row
        # violate the check. Schema-level validation (400) is the first line; this is
        # the net beneath it. Alembic autogenerate does not see CHECK constraints, so
        # the migration adds this by hand - without it the test suite (create_all)
        # runs without the net.
        CheckConstraint(
            "state NOT IN ('scheduled', 'sending') "
            "OR card_id IS NOT NULL "
            "OR (channel_id IS NOT NULL AND account_id IS NOT NULL)",
            name="ck_outgoing_sendable_has_route",
        ),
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
        # Per-user pending lookup (card-less rows have no card_id to scope on).
        Index("ix_outgoing_user_state", "user_id", "state"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    user_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # NULL for a card-less message (composed in the new-message composer). A row
    # with a card takes the card's channel; a card-less row carries its own below.
    card_id: Mapped[str | None] = mapped_column(
        String(36),
        ForeignKey("cards.id", ondelete="CASCADE"),
        nullable=True,
    )
    # The server-instance to send this post to. Nullable only so the
    # additive migration can backfill legacy rows from the parent card.
    account_id: Mapped[str | None] = mapped_column(
        String(36),
        ForeignKey("connected_accounts.id", ondelete="CASCADE"),
        nullable=True,
        index=True,
    )
    # Target of a card-less row. channel_id is the route once resolved; a sendable
    # row always has one. The denormalised names let the queue draw a row without a
    # Mattermost call. They are Mattermost-supplied plain text: interpolate with
    # {{ }} only, never through renderSafeMarkdown or into an attribute/href.
    channel_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    channel_type: Mapped[str | None] = mapped_column(String(2), nullable=True)  # O|P|D|G
    channel_display_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    team_display_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # A draft can target a person with whom no DM channel exists yet; the DM is
    # created at submit-time, so until then the person is the target. dm_* is only
    # ever set on a draft - a sendable row has resolved it into channel_id.
    dm_user_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    dm_display_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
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

# At most one card-less (new-message) draft per user - the singleton the
# /api/new-message-draft endpoint rounds-trips.
Index(
    "ux_outgoing_one_new_message_draft",
    OutgoingPost.user_id,
    unique=True,
    sqlite_where=(OutgoingPost.state == STATE_DRAFT) & OutgoingPost.card_id.is_(None),
    postgresql_where=(OutgoingPost.state == STATE_DRAFT) & OutgoingPost.card_id.is_(None),
)
