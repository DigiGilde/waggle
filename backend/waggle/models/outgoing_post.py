"""OutgoingPost - outbox entry for drafts and scheduled MM replies.

State machine:
  draft -> scheduled -> sending -> sent
                      \\          \\-> failed (token expired, MM error)
                       \\-> cancelled (by user, or thread changed)
                       \\-> failed
"""

import uuid
from datetime import datetime
from enum import StrEnum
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
    Uuid,
)
from sqlalchemy.orm import Mapped, mapped_column

from ..crypto import OUTGOING_CONTENT_DOMAIN
from .base import AccountFk, Base, EncryptedText, UserFk, UuidPk, enum_column, utcnow


class OutgoingState(StrEnum):
    DRAFT = "draft"
    SCHEDULED = "scheduled"
    SENDING = "sending"
    SENT = "sent"
    CANCELLED = "cancelled"
    FAILED = "failed"


TERMINAL_STATES = frozenset({OutgoingState.SENT, OutgoingState.CANCELLED, OutgoingState.FAILED})


class CancellationReason(StrEnum):
    USER = "cancelled_by_user"
    THREAD_CHANGED = "thread_changed"
    TOKEN_EXPIRED = "token_expired"  # noqa: S105 - cancellation reason, not a credential
    MM_FAILURE = "mm_failure"
    # scheduled_at in the past at import time
    SCHEDULE_EXPIRED = "schedule_expired_during_import"


class ChannelType(StrEnum):
    OPEN = "O"
    PRIVATE = "P"
    DIRECT = "D"
    GROUP = "G"


class OutgoingDestination(StrEnum):
    THREAD = "thread"
    CHANNEL = "channel"


class OutgoingPost(Base):
    __tablename__ = "outgoing_posts"
    __table_args__ = (
        # Idempotency: dedupe POSTs with the same (user_id, idempotency_key). Keyed on
        # user_id, not card_id, so a new message (card_id IS NULL) still dedupes:
        # NULLs compare distinct, so a card_id-based key would silently let a
        # double-submit through.
        UniqueConstraint("user_id", "idempotency_key", name="ux_outgoing_idempotency"),
        # Only a row about to send (scheduled/sending) must have a target and a
        # route. A draft may have neither (compose-first flow), and a terminal row
        # (sent/cancelled/failed) never sends again - notably the import path inserts
        # an unroutable new-message row straight as `failed` (no account_id) so it shows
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
        # A card row derives its route from the card at send time and stores no
        # channel of its own; a card-less row has no card and always carries one.
        CheckConstraint(
            "NOT (card_id IS NOT NULL AND channel_id IS NOT NULL)",
            name="ck_outgoing_route_is_card_or_channel",
        ),
        # root_id is the card-less reply's whole memory of its thread. A card row
        # resolves its root from the card at send time and must not carry a second,
        # older answer to the same question.
        CheckConstraint(
            "root_id IS NULL OR card_id IS NULL",
            name="ck_outgoing_root_is_card_less",
        ),
        # A row's card belongs to that row's owner, and so does the account whose
        # token sends it. The tick-loop runs outside the request path and has no
        # require_user guard rail; these constraints are the isolation. They also
        # subsume the single-column FKs on the columns themselves, which stay:
        # dropping the unnamed card_id one is an extra migration for no
        # behavioural gain (see revision d9126cb3b4d3).
        # NULL columns skip the check (MATCH SIMPLE), so a row without an account -
        # or, from the new message on, without a card - does not violate these.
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
        # Per-user pending lookup (new-message rows have no card_id to scope on).
        Index("ix_outgoing_user_state", "user_id", "state"),
    )

    id: Mapped[UuidPk]
    user_id: Mapped[UserFk]
    # NULL for a new message (composed in the new-message composer). A row
    # with a card takes the card's channel; a new-message row carries its own below.
    card_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(),
        ForeignKey("cards.id", ondelete="CASCADE"),
        nullable=True,
    )
    # The server-instance to send this post to. Nullable only so the
    # additive migration can backfill legacy rows from the parent card.
    account_id: Mapped[AccountFk | None]
    # Target of a card-less new-message row only; a card row derives its channel
    # from the card at send time instead. The denormalised names let the queue draw
    # a row without a Mattermost call. They are Mattermost-supplied plain text:
    # interpolate with {{ }} only, never through renderSafeMarkdown or into an
    # attribute/href.
    channel_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    channel_type: Mapped[ChannelType | None] = mapped_column(
        enum_column(ChannelType, name="ck_outgoing_posts_channel_type", length=2), nullable=True
    )
    # The thread a card-less reply belongs to, resolved when the reply was
    # composed. A card row leaves this NULL and resolves its root from the card at
    # send time; a scheduled Postvak reply has no card to resolve from hours later,
    # which is why the root is stored rather than looked up (see WDR-0011). NULL on
    # a card-less row means a plain new message, at channel level.
    root_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # Where a card's reply lands. 'channel' skips thread-root resolution and
    # posts at channel level, the path a card-less row already takes. Meaningless
    # on a card-less row, whose thread (if any) is root_id above; the runner does
    # not read it there.
    destination: Mapped[OutgoingDestination] = mapped_column(
        enum_column(OutgoingDestination, name="ck_outgoing_posts_destination", length=8),
        nullable=False,
        default=OutgoingDestination.THREAD,
        server_default=OutgoingDestination.THREAD.value,
    )
    channel_display_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    team_display_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # A draft can target a person with whom no DM channel exists yet; the DM is
    # created at submit-time, so until then the person is the target. dm_* is only
    # ever set on a draft - a sendable row has resolved it into channel_id.
    dm_user_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    dm_display_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    state: Mapped[OutgoingState] = mapped_column(
        enum_column(OutgoingState, name="ck_outgoing_posts_state", length=16),
        nullable=False,
        default=OutgoingState.DRAFT,
    )
    # Encrypted at rest (waggle-outgoing-v1): drafts and scheduled text are
    # content, and a DB dump or backup must not read as plaintext.
    content: Mapped[str] = mapped_column(
        EncryptedText(OUTGOING_CONTENT_DOMAIN), nullable=False, default=""
    )
    # NULL for drafts; required when state >= scheduled.
    scheduled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # The runner skips a row while this lies ahead: the user is editing it. Renewed
    # by the open edit dialog, so a closed tab lets it lapse instead of holding forever.
    editing_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Tie-break for multiple posts with identical scheduled_at on the same card.
    sequence: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    abort_on_thread_change: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    cancellation_reason: Mapped[CancellationReason | None] = mapped_column(
        enum_column(CancellationReason, name="ck_outgoing_posts_cancellation_reason", length=32),
        nullable=True,
    )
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


# Partial unique index: at most one draft per card.
Index(
    "ux_outgoing_one_draft_per_card",
    OutgoingPost.card_id,
    unique=True,
    postgresql_where=OutgoingPost.state == OutgoingState.DRAFT,
)

# There is deliberately no unique index on new-message drafts, nor on Postvak
# reply drafts (card-less, with a root_id): a user can keep several unfinished
# messages open at once, also several replies to one thread, each reopened by
# its own id.
