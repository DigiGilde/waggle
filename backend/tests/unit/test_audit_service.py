"""Tests for audit_service."""

from datetime import timedelta

from sqlalchemy import select

from waggle.models import AuditEvent
from waggle.models.audit_event import (
    AUDIT_RETENTION_BUCKET,
    AuditEventType,
    AuditRetentionBucket,
    event_types_in,
)
from waggle.models.base import utcnow
from waggle.services.audit_service import emit_event, purge_old_audit_events


async def test_emit_event_adds_row_to_session(session) -> None:
    await emit_event(session, AuditEventType.DATA_EXPORT, {"encrypted": False})
    await session.commit()

    rows = (await session.execute(select(AuditEvent))).scalars().all()
    assert len(rows) == 1
    assert rows[0].event_type == "data_export"
    assert rows[0].detail_json == {"encrypted": False}


async def test_emit_event_with_no_detail_uses_empty_dict(session) -> None:
    await emit_event(session, AuditEventType.DATA_EXPORT)
    await session.commit()
    row = (await session.execute(select(AuditEvent))).scalar_one()
    assert row.detail_json == {}


async def test_emit_event_does_not_commit(session) -> None:
    await emit_event(session, AuditEventType.DATA_EXPORT, {"encrypted": True})
    # Still pending in session, not committed.
    await session.rollback()
    rows = (await session.execute(select(AuditEvent))).scalars().all()
    assert rows == []


# ---------------------------------------------------------------------------
# purge_old_audit_events
# ---------------------------------------------------------------------------


async def test_purge_removes_only_old_events(session) -> None:
    """Events older than retention_days are deleted; newer ones are kept."""
    now = utcnow()

    old = AuditEvent(
        event_type=AuditEventType.DATA_EXPORT,
        occurred_at=now - timedelta(days=100),
        detail_json={},
    )
    mid = AuditEvent(
        event_type=AuditEventType.DATA_EXPORT,
        occurred_at=now - timedelta(days=50),
        detail_json={},
    )
    recent = AuditEvent(
        event_type=AuditEventType.DATA_EXPORT,
        occurred_at=now,
        detail_json={},
    )
    session.add_all([old, mid, recent])
    await session.commit()

    deleted = await purge_old_audit_events(session, retention_days=90, utility_retention_days=180)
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
        event_type=AuditEventType.DATA_EXPORT,
        occurred_at=utcnow(),
        detail_json={},
    )
    session.add(event)
    await session.commit()

    deleted = await purge_old_audit_events(session, retention_days=90, utility_retention_days=180)
    await session.commit()

    assert deleted == 0
    remaining = (await session.execute(select(AuditEvent))).scalars().all()
    assert len(remaining) == 1


# ---------------------------------------------------------------------------
# Retention buckets
# ---------------------------------------------------------------------------


def test_audit_retention_buckets_cover_every_event_type() -> None:
    """A new event type must state its bucket; inheriting one silently is the bug."""
    assert set(AUDIT_RETENTION_BUCKET) == set(AuditEventType)


def test_event_types_in_splits_the_buckets() -> None:
    utility = event_types_in(AuditRetentionBucket.UTILITY)
    standard = event_types_in(AuditRetentionBucket.STANDARD)

    assert AuditEventType.ADMIN_KEY_ROTATION in utility
    assert AuditEventType.ADMIN_KEY_ROTATION not in standard
    assert set(utility) | set(standard) == set(AuditEventType)


async def test_utility_events_outlive_the_standard_window(session) -> None:
    """Use of a system utility is kept for its own, longer window (BIO2 8.18.02)."""
    now = utcnow()
    rotation = AuditEvent(
        event_type=AuditEventType.ADMIN_KEY_ROTATION,
        occurred_at=now - timedelta(days=120),
        detail_json={},
    )
    export = AuditEvent(
        event_type=AuditEventType.DATA_EXPORT,
        occurred_at=now - timedelta(days=120),
        detail_json={},
    )
    session.add_all([rotation, export])
    await session.commit()

    deleted = await purge_old_audit_events(session, retention_days=90, utility_retention_days=180)
    await session.commit()

    assert deleted == 1
    remaining = (await session.execute(select(AuditEvent))).scalars().all()
    assert [r.id for r in remaining] == [rotation.id]


async def test_utility_events_are_purged_past_their_own_window(session) -> None:
    rotation = AuditEvent(
        event_type=AuditEventType.ADMIN_KEY_ROTATION,
        occurred_at=utcnow() - timedelta(days=200),
        detail_json={},
    )
    session.add(rotation)
    await session.commit()

    deleted = await purge_old_audit_events(session, retention_days=90, utility_retention_days=180)
    await session.commit()

    assert deleted == 1
    assert (await session.execute(select(AuditEvent))).scalars().all() == []
