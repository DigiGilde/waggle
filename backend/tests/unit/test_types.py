"""Unit tests for schemas._types module."""

from datetime import UTC, datetime

import pytest

from waggle.schemas._types import _to_utc_z


def test_to_utc_z_with_aware_datetime() -> None:
    """Aware datetimes are serialized with Z suffix."""
    dt = datetime(2030, 1, 1, 10, 0, 0, tzinfo=UTC)
    result = _to_utc_z(dt)
    assert result == "2030-01-01T10:00:00Z"


def test_utc_datetime_rejects_a_naive_value() -> None:
    """A time without a zone is not a time. Guessing UTC silently shifts it."""
    from pydantic import BaseModel, ValidationError

    from waggle.schemas._types import UtcDatetime

    class M(BaseModel):
        at: UtcDatetime

    with pytest.raises(ValidationError) as exc:
        M(at="2030-01-01T10:00:00")
    assert exc.value.errors()[0]["type"] == "timezone_aware"


def test_utc_datetime_serialises_a_non_utc_offset_as_utc() -> None:
    """The wire format is Z-suffixed UTC, whatever offset came in."""
    from pydantic import BaseModel

    from waggle.schemas._types import UtcDatetime

    class M(BaseModel):
        at: UtcDatetime

    assert M(at="2030-01-01T09:00:00+02:00").model_dump_json() == '{"at":"2030-01-01T07:00:00Z"}'
