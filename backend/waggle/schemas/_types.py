"""Shared Pydantic types for API schemas.

UtcDatetime: enforces UTC 'Z' suffix on serialization. SQLite does not store
timezone info, so outgoing datetimes may have tzinfo=None — we treat these as
UTC (convention: all timestamps in the DB are UTC).
"""

from datetime import UTC, datetime
from typing import Annotated

from pydantic import PlainSerializer


def _to_utc_z(v: datetime) -> str:
    if v.tzinfo is None:
        v = v.replace(tzinfo=UTC)
    return v.isoformat().replace("+00:00", "Z")


UtcDatetime = Annotated[datetime, PlainSerializer(_to_utc_z, return_type=str)]
