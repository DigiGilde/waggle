"""SettingsRow - per-user preferences (PK is user_id, replacing the old singleton id=1)."""

import uuid
from datetime import datetime
from enum import IntEnum, StrEnum

from sqlalchemy import (
    JSON,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Uuid,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, enum_column, utcnow


# The columns stay plain Integer; this enum is the contract at the schema edge.
class RetentionDays(IntEnum):
    """The fixed set of retention periods."""

    THIRTY = 30
    NINETY = 90
    ONE_EIGHTY = 180
    THREE_SIXTY_FIVE = 365


class Theme(StrEnum):
    SYSTEM = "system"
    LIGHT = "light"
    DARK = "dark"


def _retention_check(column: str) -> CheckConstraint:
    """The retention columns are Integer, so `enum_column()` cannot carry them:
    Enum(IntEnum) renders VARCHAR and would change the wire contract to "90"."""
    allowed = ", ".join(str(d.value) for d in RetentionDays)
    return CheckConstraint(f"{column} IN ({allowed})", name=f"ck_settings_{column}")


class SettingsRow(Base):
    __tablename__ = "settings"
    # NULL means "off", and a CHECK that evaluates to NULL counts as satisfied.
    __table_args__ = (
        _retention_check("retention_finished_posts_days"),
        _retention_check("retention_completed_cards_days"),
    )

    user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(),
        ForeignKey("users.id", ondelete="CASCADE"),
        primary_key=True,
    )
    sync_interval_seconds: Mapped[int] = mapped_column(Integer, nullable=False, default=300)
    theme: Mapped[Theme] = mapped_column(
        enum_column(Theme, name="ck_settings_theme", length=16),
        nullable=False,
        default=Theme.SYSTEM,
    )
    open_links_in_desktop_app: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="0"
    )
    # WCAG 2.1.4: single-character shortcuts can be switched off; structural
    # keys (arrows, Tab, Esc) are not gated by this.
    shortcuts_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default="1"
    )
    group_unread_by_team: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="0"
    )
    spellcheck_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default="1"
    )
    # Reassign a new list to mutate: SQLAlchemy does not track in-place changes to
    # a JSON column, so .append() is silently lost.
    hints_seen: Mapped[list[str]] = mapped_column(
        JSON, nullable=False, default=list, server_default=text("'[]'")
    )
    # NULL means the row was created after release notes shipped: a new user,
    # who gets onboarding rather than a list of past releases.
    last_seen_release: Mapped[str | None] = mapped_column(String(32), nullable=True)
    # NULL means: do not clean up this category. New rows opt in at 90 days;
    # the migration switches existing accounts off so nothing vanishes on deploy.
    retention_finished_posts_days: Mapped[int | None] = mapped_column(
        Integer, nullable=True, default=90, server_default=text("90")
    )
    retention_completed_cards_days: Mapped[int | None] = mapped_column(
        Integer, nullable=True, default=90, server_default=text("90")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )
