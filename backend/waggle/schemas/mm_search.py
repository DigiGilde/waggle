"""Schemas for searching Mattermost (`/api/mm/search`).

A hit is a `ThreadMessage` with the channel it sits in, so the client component
that draws a message elsewhere draws a hit too.
"""

import uuid
from datetime import UTC, date, datetime
from typing import Annotated, Self

from pydantic import BaseModel, Field, StringConstraints, model_validator

from ..mm_ids import MM_ID_PATTERN
from ..models.card import CardTrack
from ._types import UtcDatetime
from .mm_channel import ChannelHeader
from .mm_thread import ThreadMessage, ThreadReactor

MmId = Annotated[str, StringConstraints(pattern=MM_ID_PATTERN)]

# Bounded, so that the day before, the day after and a zone offset all stay
# inside what `date` can hold.
SearchDate = Annotated[date, Field(ge=date(1970, 1, 1), le=date(2999, 12, 31))]
SearchMoment = Annotated[
    UtcDatetime,
    Field(ge=datetime(1970, 1, 1, tzinfo=UTC), le=datetime(2999, 12, 31, tzinfo=UTC)),
]


class SearchRequest(BaseModel):
    account_id: uuid.UUID
    # Mattermost's own query syntax: quotes, `-word`, `word*`.
    terms: Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)] = ""
    from_user_ids: list[MmId] = Field(default_factory=list, max_length=5)
    only_mine: bool = False
    channel_ids: list[MmId] = Field(default_factory=list, max_length=5)
    # First and last day, both inclusive, in the zone of `time_zone_offset`.
    date_from: SearchDate | None = None
    date_to: SearchDate | None = None
    include_archived: bool = True
    time_zone_offset: int = Field(
        default=0,
        ge=-50400,
        le=50400,
        description=(
            "Seconds east of UTC. The whole period is cut in this one offset, and Waggle sends the "
            "one of its first day. So in a period that crosses a clock change, the last day ends "
            "an hour early or late."
        ),
    )
    # The `older_cursor` of the answer before this one.
    older_than: SearchMoment | None = None
    # Only the words as typed, without their other Dutch forms.
    exact_words: bool = False

    @model_validator(mode="after")
    def _check(self) -> Self:
        if self.date_from and self.date_to and self.date_to < self.date_from:
            raise ValueError("date_to is before date_from")
        if not (
            self.terms
            or self.from_user_ids
            or self.only_mine
            or self.channel_ids
            or self.date_from
            or self.date_to
        ):
            raise ValueError("nothing to search for")
        return self


class SearchHitCard(BaseModel):
    id: uuid.UUID
    track: CardTrack
    # The card is finished, not on a list any more.
    completed: bool


class SearchHit(BaseModel):
    channel_id: str
    message: ThreadMessage
    # The card the caller already has for this message.
    card: SearchHitCard | None
    # Every typed word stands in the message as typed, not only as another
    # form. One Mattermost ignores does not count, unless it is the only word.
    exact: bool


class SearchResponse(BaseModel):
    """What one search found, newest hit first."""

    hits: list[SearchHit]
    # Keyed by channel id, one for every channel in `hits`.
    channels: dict[str, ChannelHeader]
    # Mattermost answered as many hits as it ever does, so older ones may exist:
    # hand this back as `older_than` to get them. None when this is all of them.
    older_cursor: UtcDatetime | None
    # Mattermost finds nothing at all, not even without search terms.
    search_unavailable: bool
    # The day of `older_than` holds more hits than one answer carries: the rest
    # of that day is missing, and `hits` starts at the day before.
    skipped_rest_of_day: bool
    # The other forms of the typed words that `hits` were found on, most hits first.
    also_found: list[str]
    current_user: ThreadReactor
