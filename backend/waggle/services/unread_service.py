"""Pure unread arithmetic and priority seeding for the Postvak.

No HTTP handling here - `api/mm_unread` owns the fetch and the orchestration
and calls into this module for the numbers and the seed.
"""

from __future__ import annotations

from typing import Literal

from waggle.integrations.mattermost import (
    MattermostClient,
    MMChannelBrief,
    MMChannelMembership,
    MMSidebarCategory,
)


async def resolve_crt_enabled(client: MattermostClient, mm_user_id: str) -> bool:
    """Mirrors App.IsCRTEnabledForUser. `disabled`/`always_on` are decided by
    config alone - reading the preference for those wastes a round trip on
    every poll, so callers may assert it is never called in those two cases.
    """
    config = await client.get_collapsed_threads_setting()
    if config == "disabled":
        return False
    if config == "always_on":
        return True

    preference = await client.get_user_preference(
        mm_user_id, "display_settings", "collapsed_reply_threads"
    )
    if config == "default_on":
        return preference is None or preference == "on"
    # default_off (and any other value): only an explicit "on" enables it.
    return preference == "on"


def unread_count(channel: MMChannelBrief, member: MMChannelMembership, *, crt: bool) -> int:
    """App.GetChannelUnread without its mute: the server zeroes a muted
    channel, which would leave it no row anywhere, while Meelezen is exactly
    where a muted channel belongs."""
    if crt:
        raw = channel.total_msg_count_root - member.msg_count_root
    else:
        raw = channel.total_msg_count - member.msg_count
    # total_msg_count never decreases on delete, watermarks are recomputed
    # live, so the two sides can disagree and go negative.
    return max(raw, 0)


def mention_count(member: MMChannelMembership, *, crt: bool) -> int:
    """Not zeroed for a muted channel: a mention is exactly what mute is not
    meant to hide."""
    return member.mention_count_root if crt else member.mention_count


def seed_priority(
    categories: list[MMSidebarCategory], channel_id: str, *, muted: bool
) -> Literal["top", "feed"]:
    """Where a channel lands when the user has not said otherwise: the Postvak,
    unless the channel or its sidebar category is muted. The category type decides nothing -
    a channel sorted into "Kanalen" is still one you are in, and hiding it
    behind a second page made the split depend on a sidebar few people arrange.
    A channel in no category at all lands in the Postvak for the same reason."""
    if muted:
        return "feed"
    for category in categories:
        if channel_id in category.channel_ids:
            return "feed" if category.muted else "top"

    return "top"
