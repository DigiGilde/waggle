"""Tests for audit_service."""

from datetime import timedelta

import pytest
from sqlalchemy import select

from waggle.models import AuditEvent
from waggle.models.base import utcnow
from waggle.services.audit_service import emit_event, purge_old_audit_events


async def test_emit_event_adds_row_to_session(session) -> None:
    await emit_event(session, "data_export", {"encrypted": False})
    await session.commit()

    rows = (await session.execute(select(AuditEvent))).scalars().all()
    assert len(rows) == 1
    assert rows[0].event_type == "data_export"
    assert rows[0].detail_json == {"encrypted": False}


async def test_emit_event_with_no_detail_uses_empty_dict(session) -> None:
    await emit_event(session, "data_export")
    await session.commit()
    row = (await session.execute(select(AuditEvent))).scalar_one()
    assert row.detail_json == {}


async def test_emit_event_does_not_commit(session) -> None:
    await emit_event(session, "data_export", {"encrypted": True})
    # Still pending in session, not committed.
    await session.rollback()
    rows = (await session.execute(select(AuditEvent))).scalars().all()
    assert rows == []


async def test_emit_event_rejects_unknown_event_type(session) -> None:
    with pytest.raises(ValueError, match="unknown event_type"):
        await emit_event(session, "data_oops")


# ---------------------------------------------------------------------------
# purge_old_audit_events
# ---------------------------------------------------------------------------


async def test_purge_removes_only_old_events(session) -> None:
    """Events older than retention_days are deleted; newer ones are kept."""
    now = utcnow()

    old = AuditEvent(
        event_type="data_export",
        occurred_at=now - timedelta(days=100),
        detail_json={},
    )
    mid = AuditEvent(
        event_type="data_export",
        occurred_at=now - timedelta(days=50),
        detail_json={},
    )
    recent = AuditEvent(
        event_type="data_export",
        occurred_at=now,
        detail_json={},
    )
    session.add_all([old, mid, recent])
    await session.commit()

    deleted = await purge_old_audit_events(session, retention_days=90)
    await session.commit()

    assert deleted == 1
    remaining = (await session.execute(select(AuditEvent))).scalars().all()
    assert len(remaining) == 2
    remaining_ids = {r.id for r in remaining}
    assert old.id not in remaining_ids
    assert mid.id in remaining_ids
    assert recent.id in remaining_ids


async def test_purge_returns_zero_when_nothing_to_delete(session) -> None:
    """No rows older than retention window -> returns 0 without error."""
    event = AuditEvent(
        event_type="data_export",
        occurred_at=utcnow(),
        detail_json={},
    )
    session.add(event)
    await session.commit()

    deleted = await purge_old_audit_events(session, retention_days=90)
    await session.commit()

    assert deleted == 0
    remaining = (await session.execute(select(AuditEvent))).scalars().all()
    assert len(remaining) == 1
