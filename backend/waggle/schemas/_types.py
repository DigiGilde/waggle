"""Shared Pydantic types for API schemas.

UtcDatetime: enforces UTC 'Z' suffix on serialization. Input validation accepts
naive datetimes (treating them as UTC by convention), and a PlainSerializer
normalizes for output. A naive value can survive in memory when expire_on_commit
is false, so the serializer guards against it.
"""

from datetime import UTC, datetime
from typing import Annotated

from pydantic import PlainSerializer


def _to_utc_z(v: datetime) -> str:
    if v.tzinfo is None:
        v = v.replace(tzinfo=UTC)
    return v.isoformat().replace("+00:00", "Z")


UtcDatetime = Annotated[datetime, PlainSerializer(_to_utc_z, return_type=str)]
