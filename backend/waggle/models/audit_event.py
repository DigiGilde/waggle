"""AuditEvent - log of security-relevant operations (export, import, auth events).

Phase 1 (issue #46): user_id and ip_hash added. Rows created before Phase 1
keep user_id=NULL (treated as system events). New rows from authenticated
operations carry the user_id; ip_hash is a SHA-256 hex of the client IP,
truncated to 64 chars (hashed to avoid storing PII directly).

This table is now subject to GDPR retention requirements once user_id is set.
"""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import DateTime, ForeignKey, Index, String, Uuid
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, UuidPk, utcnow


class AuditEvent(Base):
    __tablename__ = "audit_events"
    __table_args__ = (Index("ix_audit_user_occurred", "user_id", "occurred_at"),)

    id: Mapped[UuidPk]
    event_type: Mapped[str] = mapped_column(String(32), nullable=False)
    occurred_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )
    detail_json: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(), ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    ip_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)


VALID_EVENT_TYPES = frozenset(
    {
        "data_export",
        "data_import_replace",
        "data_import_merge",
        # Auth events (NEN 7513 / BIO require these to be logged):
        "account_login",
        "account_logout",
        "account_deleted",
        "terms_accepted",
        # Mattermost-token lifecycle (security-relevant: a stolen token
        # could be silently re-attached without these audit-trails):
        "mm_token_connected",
        "mm_token_removed",
        # Attachment data leaving the system to Mattermost, and the quota-refusal
        # abuse/capacity signal. Draft-level attach/remove churn is deliberately
        # NOT logged - it is self-service editing, not a trust-boundary crossing.
        "outgoing_attachment_sent",
        "outgoing_attachment_quota",
        # System-initiated deletion the user did not ask for. Draft-level churn
        # stays unlogged (self-service), but this one is not the user's action.
        "retention_purged",
    }
)
