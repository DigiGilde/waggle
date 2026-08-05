"""Unit tests for schemas._types module."""

from datetime import UTC, datetime

from waggle.schemas._types import _to_utc_z


def test_to_utc_z_with_aware_datetime() -> None:
    """Aware datetimes are serialized with Z suffix."""
    dt = datetime(2030, 1, 1, 10, 0, 0, tzinfo=UTC)
    result = _to_utc_z(dt)
    assert result == "2030-01-01T10:00:00Z"


def test_to_utc_z_with_naive_datetime() -> None:
    """Naive datetimes are treated as UTC and serialized with Z suffix."""
    dt = datetime(2030, 1, 1, 10, 0, 0)  # noqa: DTZ001
    result = _to_utc_z(dt)
    assert result == "2030-01-01T10:00:00Z"
