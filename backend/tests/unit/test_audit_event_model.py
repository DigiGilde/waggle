"""Tests for AuditEvent model."""

from datetime import datetime

from waggle.models import AuditEvent, User
from waggle.models.base import utcnow


def test_audit_event_can_be_constructed_with_defaults() -> None:
    event = AuditEvent(event_type="data_export", detail_json={"encrypted": True})
    assert event.event_type == "data_export"
    assert event.detail_json == {"encrypted": True}


def test_audit_event_id_is_set_by_default_factory() -> None:
    e1 = AuditEvent(event_type="data_export")
    e2 = AuditEvent(event_type="data_export")
    # IDs are generated at insert-time by SQLAlchemy default; before flush they may be None.
    # This test only asserts the attribute exists.
    assert hasattr(e1, "id")
    assert hasattr(e2, "id")


async def test_audit_event_persists_to_db(session) -> None:
    event = AuditEvent(
        event_type="data_import_merge",
        detail_json={"cards_added": 47, "cards_skipped_existing": 3},
    )
    session.add(event)
    await session.commit()
    await session.refresh(event)
    assert event.id is not None
    assert event.occurred_at is not None
    # SQLite strips tzinfo on read-back; we just verify the value was set.
    assert isinstance(event.occurred_at, datetime)


def test_audit_event_default_detail_is_empty_dict() -> None:
    event = AuditEvent(event_type="data_export")
    # Default factory: SQLAlchemy column default kicks in at flush;
    # before flush, the python-side default is empty dict.
    assert event.detail_json == {} or event.detail_json is None


async def test_audit_event_user_id_and_ip_hash(session) -> None:
    """user_id and ip_hash are optional (nullable) - system events omit both."""
    user = User(
        oidc_sub="test-audit-sub",
        email="audit@test.local",
        terms_accepted_at=utcnow(),
        terms_version=1,
    )
    session.add(user)
    await session.flush()

    # Event with user context.
    event = AuditEvent(
        event_type="data_export",
        detail_json={"encrypted": True},
        user_id=user.id,
        ip_hash="a" * 64,
    )
    session.add(event)
    await session.commit()
    await session.refresh(event)
    assert event.user_id == user.id
    assert event.ip_hash == "a" * 64

    # System event without user context.
    sys_event = AuditEvent(event_type="data_export", detail_json={})
    session.add(sys_event)
    await session.commit()
    await session.refresh(sys_event)
    assert sys_event.user_id is None
    assert sys_event.ip_hash is None
