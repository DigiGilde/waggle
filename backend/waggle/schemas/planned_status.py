"""Pydantic schemas for the custom status and the statuses planned for later."""

import uuid
from datetime import timedelta
from typing import Annotated, Literal, Self

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, model_validator

from ..mm_ids import MM_EMOJI_NAME_PATTERN
from ..models.base import utcnow
from ..models.planned_status import PlannedStatusState
from ._types import UtcDatetime

# Mattermost cuts the text off at this many characters.
STATUS_TEXT_MAX = 100
MIN_LEAD = timedelta(minutes=1)


def _one_line(value: str) -> str:
    return " ".join(value.split())


class PlannedStatusFields(BaseModel):
    """`emoji` is a Mattermost emoji name (`palm_tree`), not the character."""

    model_config = ConfigDict(extra="forbid")

    emoji: str = Field(min_length=1, max_length=64, pattern=MM_EMOJI_NAME_PATTERN)
    text: Annotated[str, Field(max_length=STATUS_TEXT_MAX), AfterValidator(_one_line)] = ""
    # None, or a moment that has passed, means now.
    starts_at: UtcDatetime | None = None
    # None: until the user clears it or a later planned status starts.
    ends_at: UtcDatetime | None = None

    @model_validator(mode="after")
    def _end_after_start(self) -> Self:
        if self.ends_at is None:
            return self
        start = max(self.starts_at, utcnow()) if self.starts_at else utcnow()
        if self.ends_at < start + MIN_LEAD:
            raise ValueError("ends_at must be at least a minute after the start")
        return self


class PlannedStatusCreate(PlannedStatusFields):
    account_ids: list[uuid.UUID] = Field(min_length=1, max_length=20)


class PlannedStatusRead(BaseModel):
    id: uuid.UUID
    account_id: uuid.UUID
    emoji: str
    text: str
    starts_at: UtcDatetime
    ends_at: UtcDatetime | None
    state: PlannedStatusState
    # Why a scheduled status is not set, or will not be: `reconnect` waits for the
    # user to link the server again, `retry` for Mattermost to answer.
    waiting_for: Literal["reconnect", "retry"] | None
    # Dutch, shown as is. Only on a failed one.
    failure_detail: str | None


class PlannedStatusList(BaseModel):
    items: list[PlannedStatusRead]


class CustomStatus(BaseModel):
    emoji: str
    text: str
    # Of a planned one, the end that Waggle keeps: Mattermost does not know it.
    expires_at: UtcDatetime | None


class CurrentStatus(BaseModel):
    """What one linked server shows right now."""

    account_id: uuid.UUID
    status: CustomStatus | None
    # The planned status this is, or None when it was set outside Waggle.
    planned_status_id: uuid.UUID | None
    # `reconnect`: the token no longer works. `unreachable`: no usable answer.
    problem: Literal["reconnect", "unreachable"] | None


class CurrentStatusList(BaseModel):
    items: list[CurrentStatus]
