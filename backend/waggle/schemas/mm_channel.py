"""Schemas for the channel page (`/api/mm/channels`).

A whitelist over Mattermost's own objects, like `unread`: the header's fields
carry the names `UnreadRow` gives them, and the messages are `ThreadMessage`,
so the client components that draw a Postvak row draw a channel page too.
"""

from pydantic import BaseModel

from ..models.outgoing_post import ChannelType
from .mm_thread import ThreadMessage, ThreadReactor


class ChannelHeader(BaseModel):
    """Which channel or conversation the page shows."""

    channel_id: str
    channel_type: ChannelType
    # For D and G built from the participants: their own name is unusable.
    # "" when Mattermost would not describe the channel.
    display_name: str
    # The other people in a D or G channel. Empty for a channel.
    participant_ids: list[str] = []
    team_id: str | None
    # The team's human-readable name. None for a DM or group channel.
    team_display_name: str | None = None
    # The team's URL slug, which a Mattermost permalink needs.
    team_name: str | None = None
    # Archived in Mattermost: it can be read, not written or reacted in.
    archived: bool = False


class ChannelPostsResponse(BaseModel):
    """One page of a channel's messages, oldest first."""

    channel: ChannelHeader
    messages: list[ThreadMessage]
    # Mattermost has a post before the oldest one in `messages`.
    has_earlier: bool
    # Mattermost has a post after the newest one in `messages`.
    has_later: bool
    # Only with `around_id`: the message the window was built around, which is
    # the thread's root when a reply was asked for with collapsed threads on.
    anchor_post_id: str | None
    # Collapsed Reply Threads is on: replies are not in `messages`, and a root
    # carries its thread's count, last reply and follow state instead.
    collapsed_threads: bool
    current_user: ThreadReactor
