"""AuditEvent - log of security-relevant operations (export, import, auth events).

Phase 1 (issue #46): user_id and ip_hash added. Rows created before Phase 1
keep user_id=NULL (treated as system events). New rows from authenticated
operations carry the user_id; ip_hash is a SHA-256 hex of the client IP,
truncated to 64 chars (hashed to avoid storing PII directly).

This table is now subject to GDPR retention requirements once user_id is set.
"""

import uuid
from datetime import datetime
from enum import StrEnum
from typing import Any

from sqlalchemy import JSON, DateTime, ForeignKey, Index, String, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, UuidPk, enum_column, utcnow


class AuditEventType(StrEnum):
    DATA_EXPORT = "data_export"
    DATA_IMPORT_REPLACE = "data_import_replace"
    DATA_IMPORT_MERGE = "data_import_merge"
    # Auth events (NEN 7513 / BIO require these to be logged):
    ACCOUNT_LOGIN = "account_login"
    ACCOUNT_LOGOUT = "account_logout"
    ACCOUNT_DELETED = "account_deleted"
    TERMS_ACCEPTED = "terms_accepted"
    # Mattermost-token lifecycle (security-relevant: a stolen token
    # could be silently re-attached without these audit-trails):
    MM_TOKEN_CONNECTED = "mm_token_connected"  # noqa: S105 - event name, not a credential
    MM_TOKEN_REMOVED = "mm_token_removed"  # noqa: S105 - event name, not a credential
    # Attachment data leaving the system to Mattermost, and the quota-refusal
    # abuse/capacity signal. Draft-level attach/remove churn is deliberately
    # NOT logged - it is self-service editing, not a trust-boundary crossing.
    OUTGOING_ATTACHMENT_SENT = "outgoing_attachment_sent"
    OUTGOING_ATTACHMENT_QUOTA = "outgoing_attachment_quota"
    # System-initiated deletion the user did not ask for. Draft-level churn
    # stays unlogged (self-service), but this one is not the user's action.
    RETENTION_PURGED = "retention_purged"
    # Failed security events. Only the bounded ones get a row; floodable
    # refusals are log-only - see waggle/security_events.py.
    LOGIN_FAILED = "login_failed"
    BACKCHANNEL_LOGOUT = "backchannel_logout"
    # Admin CLI, so there is no web user and user_id is null.
    ADMIN_KEY_ROTATION = "admin_key_rotation"


class AuditRetentionBucket(StrEnum):
    """Which retention window an event type is kept under.

    UTILITY is use of a system utility, which BIO2 8.18.02 wants kept for six
    months; STANDARD is the risk-based window for everything else (8.15.04).
    """

    STANDARD = "standard"
    UTILITY = "utility"


# Every member states its bucket by hand: a new event type must decide how long
# it is kept, and test_audit_retention_buckets fails while it has not.
AUDIT_RETENTION_BUCKET: dict[AuditEventType, AuditRetentionBucket] = {
    AuditEventType.DATA_EXPORT: AuditRetentionBucket.STANDARD,
    AuditEventType.DATA_IMPORT_REPLACE: AuditRetentionBucket.STANDARD,
    AuditEventType.DATA_IMPORT_MERGE: AuditRetentionBucket.STANDARD,
    AuditEventType.ACCOUNT_LOGIN: AuditRetentionBucket.STANDARD,
    AuditEventType.ACCOUNT_LOGOUT: AuditRetentionBucket.STANDARD,
    AuditEventType.ACCOUNT_DELETED: AuditRetentionBucket.STANDARD,
    AuditEventType.TERMS_ACCEPTED: AuditRetentionBucket.STANDARD,
    AuditEventType.MM_TOKEN_CONNECTED: AuditRetentionBucket.STANDARD,
    AuditEventType.MM_TOKEN_REMOVED: AuditRetentionBucket.STANDARD,
    AuditEventType.OUTGOING_ATTACHMENT_SENT: AuditRetentionBucket.STANDARD,
    AuditEventType.OUTGOING_ATTACHMENT_QUOTA: AuditRetentionBucket.STANDARD,
    AuditEventType.RETENTION_PURGED: AuditRetentionBucket.STANDARD,
    AuditEventType.LOGIN_FAILED: AuditRetentionBucket.STANDARD,
    AuditEventType.BACKCHANNEL_LOGOUT: AuditRetentionBucket.STANDARD,
    AuditEventType.ADMIN_KEY_ROTATION: AuditRetentionBucket.UTILITY,
}


def event_types_in(bucket: AuditRetentionBucket) -> list[AuditEventType]:
    """The event types kept under `bucket`, for one DELETE per bucket."""
    return [t for t, b in AUDIT_RETENTION_BUCKET.items() if b is bucket]


class AuditEvent(Base):
    __tablename__ = "audit_events"
    __table_args__ = (Index("ix_audit_user_occurred", "user_id", "occurred_at"),)

    id: Mapped[UuidPk]
    event_type: Mapped[AuditEventType] = mapped_column(
        enum_column(AuditEventType, name="ck_audit_events_event_type", length=32),
        nullable=False,
    )
    occurred_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )
    detail_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(), ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    ip_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)
