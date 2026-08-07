"""ConnectedAccount - Mattermost token storage (encrypted)."""

from datetime import datetime
from enum import StrEnum
from typing import Any

from sqlalchemy import JSON, DateTime, Integer, LargeBinary, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, UserFk, UuidPk, enum_column, utcnow


class AccountProvider(StrEnum):
    MATTERMOST = "mattermost"


class AccountStatus(StrEnum):
    OK = "ok"
    EXPIRED = "expired"
    ERROR = "error"


class ConnectedAccount(Base):
    __tablename__ = "connected_accounts"
    __table_args__ = (
        UniqueConstraint(
            "provider", "base_url", "user_id", name="ux_accounts_provider_base_url_user"
        ),
        # FK target for outgoing_posts(account_id, user_id): the token that sends a
        # row belongs to that row's owner. `id` is already the PK, so this constraint
        # adds no restriction - it exists only so a composite FK can reference it.
        UniqueConstraint("id", "user_id", name="ux_accounts_id_user"),
    )

    id: Mapped[UuidPk]
    user_id: Mapped[UserFk]
    # Plain string, not enum_column: AccountProvider is expected to grow beyond
    # "mattermost" (the GitHub integration will return), and a CHECK would block
    # a value the enum doesn't list yet.
    provider: Mapped[str] = mapped_column(String(16), nullable=False)
    # Server-instance URL. Promoted out of `meta` so it can carry the
    # uniqueness constraint (one account per provider+server) as a plain
    # column index instead of a JSON-expression index.
    base_url: Mapped[str] = mapped_column(String(512), nullable=False)
    token_encrypted: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    meta: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    status: Mapped[AccountStatus] = mapped_column(
        enum_column(AccountStatus, name="ck_connected_accounts_status", length=16),
        nullable=False,
        default=AccountStatus.OK,
    )
    status_detail: Mapped[str | None] = mapped_column(String(500), nullable=True)
    last_verified_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    last_sync_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    next_sync_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, index=True
    )
    consecutive_sync_failures: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0"
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )
