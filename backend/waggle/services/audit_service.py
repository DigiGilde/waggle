"""Audit event emission helper.

Caller controls the transaction: emit_event() only adds to the session.
This keeps the event write atomic with the import operation it logs.
A rollback erases both, which is what the spec requires (no event for
failed/rolled-back imports).
"""

import uuid
from datetime import timedelta
from typing import Any, cast

from sqlalchemy import CursorResult, delete
from sqlalchemy.ext.asyncio import AsyncSession

from ..models import AuditEvent
from ..models.audit_event import VALID_EVENT_TYPES
from ..models.base import utcnow


async def purge_old_audit_events(session: AsyncSession, retention_days: int) -> int:
    """Delete audit_events rows older than retention_days and return the count removed.

    This is a privacy-by-design measure (GDPR data minimisation). Runs inside
    the caller's transaction; caller is responsible for commit.
    """
    cutoff = utcnow() - timedelta(days=retention_days)
    # session.execute() returns Result[Any] in stubs; for DELETE the runtime
    # value is a CursorResult that exposes rowcount. Narrow it explicitly.
    result = cast(
        CursorResult,
        await session.execute(delete(AuditEvent).where(AuditEvent.occurred_at < cutoff)),
    )
    return result.rowcount or 0


async def emit_event(
    session: AsyncSession,
    event_type: str,
    detail: dict[str, Any] | None = None,
    *,
    user_id: uuid.UUID | None = None,
    ip_hash: str | None = None,
) -> AuditEvent:
    if event_type not in VALID_EVENT_TYPES:
        raise ValueError(f"unknown event_type: {event_type}")
    event = AuditEvent(
        event_type=event_type,
        user_id=user_id,
        ip_hash=ip_hash,
        detail_json=detail or {},
    )
    session.add(event)
    return event
