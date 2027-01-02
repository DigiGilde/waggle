"""SyncLog - failed sync and cleanup runs. Successful ones leave no row."""

import uuid
from datetime import datetime
from enum import StrEnum

from sqlalchemy import DateTime, ForeignKey, Integer, String, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, UserFk, enum_column, utcnow


class SyncJobType(StrEnum):
    SYNC_POLL = "sync_poll"
    UNSAVE_RETRY = "unsave_retry"
    MANUAL_TRIGGER = "manual_trigger"


class SyncStatus(StrEnum):
    SUCCESS = "success"
    ERROR = "error"


class SyncProvider(StrEnum):
    MATTERMOST = "mattermost"


class SyncLog(Base):
    __tablename__ = "sync_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    # Plain string, not enum_column: SyncProvider is expected to grow beyond
    # "mattermost" (the GitHub integration will return), and a CHECK would block
    # a value the enum doesn't list yet.
    provider: Mapped[str] = mapped_column(String(16), nullable=False)
    job_type: Mapped[SyncJobType] = mapped_column(
        enum_column(SyncJobType, name="ck_sync_logs_job_type", length=32), nullable=False
    )
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    status: Mapped[SyncStatus] = mapped_column(
        enum_column(SyncStatus, name="ck_sync_logs_status", length=16),
        nullable=False,
        default=SyncStatus.SUCCESS,
    )
    items_imported: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    items_updated: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    user_id: Mapped[UserFk]
    account_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(),
        ForeignKey("connected_accounts.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    error_message: Mapped[str | None] = mapped_column(String(1000), nullable=True)
