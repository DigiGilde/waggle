"""SettingsRow - per-user preferences (PK is user_id, replacing the old singleton id=1)."""

import uuid
from datetime import datetime
from enum import IntEnum, StrEnum

from sqlalchemy import (
    JSON,
    Boolean,
    DateTime,
    ForeignKey,
    Integer,
    Uuid,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, enum_column, utcnow


class RetentionDays(IntEnum):
    """The fixed set of retention periods. The columns stay plain Integer;
    this enum is the contract enforced at the schema edge."""

    THIRTY = 30
    NINETY = 90
    ONE_EIGHTY = 180
    THREE_SIXTY_FIVE = 365


class Theme(StrEnum):
    SYSTEM = "system"
    LIGHT = "light"
    DARK = "dark"


class SettingsRow(Base):
    __tablename__ = "settings"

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
    # Reassign a new list to mutate: SQLAlchemy does not track in-place changes to
    # a JSON column, so .append() is silently lost.
    hints_seen: Mapped[list[str]] = mapped_column(
        JSON, nullable=False, default=list, server_default=text("'[]'")
    )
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
