"""ConnectedAccount - Mattermost token storage (encrypted)."""

from datetime import datetime
from typing import Any

from sqlalchemy import JSON, DateTime, ForeignKey, Integer, LargeBinary, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, new_uuid, utcnow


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

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    user_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    provider: Mapped[str] = mapped_column(String(16), nullable=False)
    # Server-instance URL. Promoted out of `meta` so it can carry the
    # uniqueness constraint (one account per provider+server) portably —
    # a JSON-expression unique index is not portable across SQLite/Postgres.
    base_url: Mapped[str] = mapped_column(String(512), nullable=False)
    token_encrypted: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    meta: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="ok")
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


VALID_PROVIDERS = frozenset({"mattermost"})
VALID_ACCOUNT_STATUSES = frozenset({"ok", "expired", "error"})
