"""PlannedStatus - a Mattermost custom status to set at a later moment.

A row exists only while it still means something:
  scheduled -> active -> (row deleted once it is cleared or something replaces it)
           \\-> failed (missed, or refused by Mattermost)

Mattermost never hears of the end, because it would show it next to the status.
Waggle clears the status itself, and only while it is still the one it set.
"""

from datetime import datetime
from enum import StrEnum

from sqlalchemy import CheckConstraint, DateTime, ForeignKeyConstraint, Index, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from ..crypto import PLANNED_STATUS_DOMAIN
from .base import AccountFk, Base, EncryptedText, UserFk, UuidPk, enum_column, utcnow


class PlannedStatusState(StrEnum):
    SCHEDULED = "scheduled"
    ACTIVE = "active"
    FAILED = "failed"


class PlannedStatus(Base):
    __tablename__ = "planned_statuses"
    __table_args__ = (
        CheckConstraint("ends_at IS NULL OR ends_at > starts_at", name="ck_planned_statuses_order"),
        # The runner works outside the request path: this is what ties the token
        # that sets the status to the row's owner.
        ForeignKeyConstraint(
            ["account_id", "user_id"],
            ["connected_accounts.id", "connected_accounts.user_id"],
            ondelete="CASCADE",
            name="fk_planned_status_account_user",
        ),
        Index("ix_planned_statuses_due", "state", "starts_at"),
    )

    id: Mapped[UuidPk]
    user_id: Mapped[UserFk]
    account_id: Mapped[AccountFk]
    # A Mattermost emoji name, not the character.
    emoji: Mapped[str] = mapped_column(String(64), nullable=False)
    text: Mapped[str] = mapped_column(EncryptedText(PLANNED_STATUS_DOMAIN), nullable=False)
    starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    # NULL: stays until the user clears it or a later planned status starts.
    ends_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    state: Mapped[PlannedStatusState] = mapped_column(
        enum_column(PlannedStatusState, name="ck_planned_statuses_state", length=16),
        nullable=False,
        default=PlannedStatusState.SCHEDULED,
    )
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    next_attempt_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Dutch, shown to the user.
    failure_detail: Mapped[str | None] = mapped_column(String(300), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )
