"""Unit tests for Card model - covers the `stage` derived property.

These tests exercise the Card.stage classifier in isolation by constructing
Card instances directly (no DB roundtrip required). The stage property maps
the (track, completed_at, bubble_up_at, started_at, viewed_at) tuple to a
human-readable label used for logging/debug.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from waggle.models import Card
from waggle.models.base import utcnow


def _make_card(**kwargs) -> Card:
    """Construct a Card with sensible defaults; kwargs override."""
    base = {
        "user_id": "u-1",
        "source": "mattermost",
        "source_id": "p-1",
        "track": "inbox",
        "position": 100,
        "source_data": {},
    }
    base.update(kwargs)
    return Card(**base)


def test_stage_completed_inbox_is_voltooid() -> None:
    card = _make_card(track="inbox", completed_at=utcnow())
    assert card.stage == "voltooid"


def test_stage_completed_reading_list_is_gelezen() -> None:
    card = _make_card(track="reading_list", completed_at=utcnow())
    assert card.stage == "gelezen"


def test_stage_future_bubble_up_returns_bubble_up() -> None:
    """Bubble-up takes precedence over track/started_at when in the future."""
    future = utcnow() + timedelta(hours=2)
    card = _make_card(track="inbox", bubble_up_at=future, started_at=utcnow())
    assert card.stage == "bubble-up"


def test_stage_future_bubble_up_with_naive_datetime_returns_bubble_up() -> None:
    """SQLite drops tzinfo; the property must re-attach UTC before comparing."""
    future_naive = (datetime.now(UTC) + timedelta(hours=2)).replace(tzinfo=None)
    card = _make_card(track="inbox", bubble_up_at=future_naive)
    assert card.stage == "bubble-up"


def test_stage_past_bubble_up_falls_through() -> None:
    """An expired bubble_up_at must NOT mask the underlying classification."""
    past = utcnow() - timedelta(hours=1)
    # No started_at, no viewed_at -> 'nieuw'.
    card = _make_card(track="inbox", bubble_up_at=past)
    assert card.stage == "nieuw"


def test_stage_reading_list_unread_is_ongelezen() -> None:
    card = _make_card(track="reading_list")
    assert card.stage == "ongelezen"


def test_stage_started_inbox_is_doe_nu() -> None:
    card = _make_card(track="inbox", started_at=utcnow())
    assert card.stage == "doe-nu"


def test_stage_unviewed_inbox_is_nieuw() -> None:
    card = _make_card(track="inbox")  # nothing set
    assert card.stage == "nieuw"


def test_stage_viewed_but_not_started_is_backlog() -> None:
    card = _make_card(track="inbox", viewed_at=utcnow())
    assert card.stage == "backlog"
