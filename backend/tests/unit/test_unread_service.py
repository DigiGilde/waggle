"""Tests for unread_service: CRT resolution, unread/mention arithmetic and
the priority seed. Pure logic, no HTTP - resolve_crt_enabled mocks the client.
"""

from __future__ import annotations

from unittest.mock import AsyncMock

import pytest

from waggle.integrations.mattermost import (
    MMChannelBrief,
    MMChannelMembership,
    MMSidebarCategory,
)
from waggle.services.unread_service import (
    mention_count,
    resolve_crt_enabled,
    seed_priority,
    unread_count,
)


def _channel(**overrides: object) -> MMChannelBrief:
    base = dict(
        id="c1",
        type="O",
        display_name="general",
        name="general",
        team_id="t1",
        total_msg_count=0,
        total_msg_count_root=0,
    )
    base.update(overrides)
    return MMChannelBrief(**base)  # type: ignore[arg-type]


def _member(**overrides: object) -> MMChannelMembership:
    base = dict(
        channel_id="c1",
        msg_count=0,
        msg_count_root=0,
        mention_count=0,
        mention_count_root=0,
        last_viewed_at_ms=0,
        muted=False,
    )
    base.update(overrides)
    return MMChannelMembership(**base)  # type: ignore[arg-type]


# --------------------------------------------------------------------------- #
# resolve_crt_enabled
# --------------------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_crt_disabled_short_circuits_without_reading_preference() -> None:
    client = AsyncMock()
    client.get_collapsed_threads_setting.return_value = "disabled"

    result = await resolve_crt_enabled(client, "u1")

    assert result is False
    client.get_user_preference.assert_not_called()


@pytest.mark.asyncio
async def test_crt_always_on_short_circuits_without_reading_preference() -> None:
    client = AsyncMock()
    client.get_collapsed_threads_setting.return_value = "always_on"

    result = await resolve_crt_enabled(client, "u1")

    assert result is True
    client.get_user_preference.assert_not_called()


@pytest.mark.asyncio
async def test_crt_default_on_stays_on_when_preference_unset() -> None:
    client = AsyncMock()
    client.get_collapsed_threads_setting.return_value = "default_on"
    client.get_user_preference.return_value = None

    result = await resolve_crt_enabled(client, "u1")

    assert result is True
    client.get_user_preference.assert_awaited_once_with(
        "u1", "display_settings", "collapsed_reply_threads"
    )


@pytest.mark.asyncio
async def test_crt_default_on_turns_off_when_preference_is_not_on() -> None:
    client = AsyncMock()
    client.get_collapsed_threads_setting.return_value = "default_on"
    client.get_user_preference.return_value = "off"

    result = await resolve_crt_enabled(client, "u1")

    assert result is False


@pytest.mark.asyncio
async def test_crt_default_off_stays_off_when_preference_unset() -> None:
    client = AsyncMock()
    client.get_collapsed_threads_setting.return_value = "default_off"
    client.get_user_preference.return_value = None

    result = await resolve_crt_enabled(client, "u1")

    assert result is False
    client.get_user_preference.assert_awaited_once_with(
        "u1", "display_settings", "collapsed_reply_threads"
    )


@pytest.mark.asyncio
async def test_crt_default_off_turns_on_when_preference_is_exactly_on() -> None:
    client = AsyncMock()
    client.get_collapsed_threads_setting.return_value = "default_off"
    client.get_user_preference.return_value = "on"

    result = await resolve_crt_enabled(client, "u1")

    assert result is True


@pytest.mark.asyncio
async def test_crt_default_off_stays_off_on_other_preference_value() -> None:
    client = AsyncMock()
    client.get_collapsed_threads_setting.return_value = "default_off"
    client.get_user_preference.return_value = "true"

    result = await resolve_crt_enabled(client, "u1")

    assert result is False


# --------------------------------------------------------------------------- #
# unread_count
# --------------------------------------------------------------------------- #


def test_unread_count_crt_on_uses_root_counts() -> None:
    channel = _channel(total_msg_count_root=10, total_msg_count=99)
    member = _member(msg_count_root=4, msg_count=99)

    assert unread_count(channel, member, crt=True) == 6


def test_unread_count_crt_off_uses_non_root_counts() -> None:
    channel = _channel(total_msg_count_root=99, total_msg_count=10)
    member = _member(msg_count_root=99, msg_count=4)

    assert unread_count(channel, member, crt=False) == 6


def test_unread_count_muted_counts_like_any_other_channel() -> None:
    """Mattermost zeroes it; Waggle needs the number to give the channel a row."""
    channel = _channel(total_msg_count_root=10, total_msg_count=12)
    member = _member(msg_count_root=4, msg_count=4, muted=True)

    assert unread_count(channel, member, crt=True) == 6
    assert unread_count(channel, member, crt=False) == 8


def test_unread_count_clamps_negative_to_zero() -> None:
    channel = _channel(total_msg_count_root=4, total_msg_count=4)
    member = _member(msg_count_root=10, msg_count=10)

    assert unread_count(channel, member, crt=True) == 0
    assert unread_count(channel, member, crt=False) == 0


# --------------------------------------------------------------------------- #
# mention_count
# --------------------------------------------------------------------------- #


def test_mention_count_crt_on_uses_root_mentions() -> None:
    member = _member(mention_count_root=3, mention_count=99)

    assert mention_count(member, crt=True) == 3


def test_mention_count_crt_off_uses_non_root_mentions() -> None:
    member = _member(mention_count_root=99, mention_count=3)

    assert mention_count(member, crt=False) == 3


def test_mention_count_survives_mute() -> None:
    member = _member(mention_count_root=2, mention_count=5, muted=True)

    assert mention_count(member, crt=True) == 2
    assert mention_count(member, crt=False) == 5


# --------------------------------------------------------------------------- #
# seed_priority
# --------------------------------------------------------------------------- #


def _category(**overrides: object) -> MMSidebarCategory:
    base = dict(
        id="cat1",
        type="channels",
        display_name="Channels",
        muted=False,
        channel_ids=("c1",),
    )
    base.update(overrides)
    return MMSidebarCategory(**base)  # type: ignore[arg-type]


def test_seed_priority_puts_every_category_in_the_postvak() -> None:
    """The split is the user's to make with a triage rule; the sidebar only
    keeps muted channels out of the way."""
    for kind in ("favorites", "custom", "direct_messages", "channels", "something_new"):
        assert seed_priority([_category(type=kind)], "c1", muted=False) == "top", kind


def test_seed_priority_muted_category_is_feed_whatever_its_type() -> None:
    cats = [_category(type="favorites", muted=True)]
    assert seed_priority(cats, "c1", muted=False) == "feed"


def test_seed_priority_uncategorised_channel_is_top() -> None:
    """No category at all is still a channel you are in."""
    assert seed_priority([], "c1", muted=False) == "top"
    assert seed_priority([_category(channel_ids=("other",))], "c1", muted=False) == "top"


def test_seed_priority_muted_channel_is_feed_in_any_category() -> None:
    assert seed_priority([_category()], "c1", muted=True) == "feed"
    assert seed_priority([], "c1", muted=True) == "feed"
