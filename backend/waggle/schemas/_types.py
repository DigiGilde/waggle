"""Shared Pydantic types for API schemas."""

from datetime import UTC, datetime
from typing import Annotated

from pydantic import AwareDatetime, PlainSerializer


def _to_utc_z(v: datetime) -> str:
    return v.astimezone(UTC).isoformat().replace("+00:00", "Z")


# Timezone-aware in, Z-suffixed UTC out. A naive value is refused rather than
# assumed to be UTC: for a value a client sent, that assumption silently shifts
# it by the client's offset.
UtcDatetime = Annotated[AwareDatetime, PlainSerializer(_to_utc_z, return_type=str)]
