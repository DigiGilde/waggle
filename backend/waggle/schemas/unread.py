"""Schemas for the Postvak endpoints (`/api/mm/unread`).

A whitelist over Mattermost's own objects, like `mm_thread`: the counts, the
labels and the ids leave the backend, never a raw MM channel, member or thread.
The message payload is `ThreadMessage`, so one frontend component renders a
card, a channel window and an unread window alike.
"""

import uuid
from typing import Literal

from pydantic import BaseModel

from ..models.triage_rule import TriagePriority, TriageScope
from .mm_thread import ThreadMessage, ThreadReactor


class UnreadThread(BaseModel):
    """A thread inside the row's channel that still has unread replies.

    Mattermost keeps thread read state in its own ledger, with its own cursor,
    so a thread stays a separate source here - the client weaves the two into
    one stream, and moves each cursor separately. Its counts fold into the
    row's own totals and do not travel: one row, one number.
    """

    # The root post id, which is also the thread id Mattermost uses.
    id: str


class UnreadRow(BaseModel):
    """One row of the Postvak: one channel, threads inside it included."""

    channel_id: str
    # MM channel type: O(pen), P(rivate), D(irect), G(roup).
    channel_type: str
    # For D and G built from the participants: their own name is unusable.
    display_name: str
    # The other people in a D or G channel, so the row can draw their avatars.
    # Empty for a channel, which is not a conversation between named people.
    participant_ids: list[str] = []
    team_id: str | None
    # The team's human-readable name, never its URL slug. None for a DM or
    # group channel, which belongs to no team.
    team_display_name: str | None = None
    # The team's URL slug, which a Mattermost permalink needs: a link to a post
    # is /{slug}/pl/{post_id}. None for a DM or group channel - those go
    # through /_redirect/pl/{post_id} instead (see build_permalink).
    team_name: str | None = None
    # The channel's own unread messages plus the unread replies of every
    # thread inside it: one row, one honest number.
    unread_count: int
    mention_count: int
    muted: bool
    # Mattermost's per-channel "follow every new thread" setting.
    auto_follow_threads: bool = False
    # The threads inside this channel that carry unread replies, newest first.
    threads: list[UnreadThread] = []
    # `hidden` only reaches the client on a row with a mention: a hidden
    # channel without one gets no row at all.
    priority: Literal["top", "feed", "hidden"]
    # Where the priority came from: the user's own override on this channel or
    # on its team, a mute in MM, the MM sidebar, or the fallback for a channel that sits in
    # no category at all. The row says so, because an overridden row does not
    # follow a reorganised sidebar and has to be able to explain that.
    priority_source: Literal["channel_rule", "team_rule", "muted", "sidebar", "default"]
    # ms epoch of the newest activity, for ordering.
    last_activity_at: int


class UnreadList(BaseModel):
    items: list[UnreadRow]


class UnreadPostsResponse(BaseModel):
    """The unread window of one channel, with the read context around it."""

    channel_id: str
    unread_count: int
    # The subset of `messages` that is newer than the caller's read cursor.
    # Empty when Mattermost answered with read history only.
    unread_post_ids: list[str]
    messages: list[ThreadMessage]
    # Mattermost has a post before the oldest one in `messages` (its PostList
    # `prev_post_id`): what decides whether "Toon eerdere berichten" is offered.
    has_earlier: bool
    # Collapsed Reply Threads is on: replies are not in `messages`, and a root
    # carries its thread's count, last reply and follow state instead.
    collapsed_threads: bool = False
    current_user: ThreadReactor


class ThreadPostsResponse(BaseModel):
    """One thread's posts, with the unread replies named."""

    thread_id: str
    channel_id: str
    unread_post_ids: list[str]
    messages: list[ThreadMessage]
    current_user: ThreadReactor


class ChannelReadResponse(BaseModel):
    channel_id: str
    # The cursor as it was before this call, so the client can offer undo.
    previous_last_viewed_at: int


class ChannelReadAllResponse(BaseModel):
    """The unbounded write: everything in the channel, up to Mattermost's clock."""

    channel_id: str
    # The cursor as it was before this call. Unlike the bounded `/read` there
    # is no post to revert to - set_post_unread cannot re-point at a bare
    # timestamp - so a caller can display this but not use it to undo.
    previous_last_viewed_at: int


class ThreadFollowResponse(BaseModel):
    thread_id: str
    following: bool


class AutoFollowThreadsResponse(BaseModel):
    channel_id: str
    enabled: bool


class ThreadReadResponse(BaseModel):
    # The cursor as it was before this call: an undo needs it, and the caller
    # already knows which thread it wrote to.
    previous_last_viewed_at: int


class TriageRuleRead(BaseModel):
    """One stored override. Absence of a row is the sidebar deciding, so there
    is nothing to read for a channel the user never touched."""

    account_id: uuid.UUID
    scope: TriageScope
    scope_id: str
    priority: TriagePriority


class TriageChannelRule(BaseModel):
    """A channel override, named so a list of them can be read."""

    channel_id: str
    priority: TriagePriority
    # None when the channel is gone from your channel list: left or archived.
    display_name: str | None
    channel_type: str | None
    team_display_name: str | None


class TriageChannelRuleList(BaseModel):
    items: list[TriageChannelRule]


class TriageRuleCleared(BaseModel):
    # False when there was nothing to clear: clearing is idempotent, and the
    # caller still gets to know whether it changed anything.
    cleared: bool
