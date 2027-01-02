"""Schemas for the new-message composer's target/people lookups.

`Target` is a whitelist: only these fields ever leave the backend, never a raw
Mattermost object. There is deliberately NO avatar_url - the frontend builds
`/api/mm/avatar/{mm_user_id}?v={avatar_version}` itself, so an MM-supplied URL
never reaches an `<img src>`. Nor are there channel/team slugs: the only thing
they serve is a `~name` or a channel URL, and mm_targets_service builds both, so
the slug inventory stays server-side. The denormalised name fields are MM plain
text: the frontend interpolates them with `{{ }}` only, never through markdown
or into an attribute/href.
"""

from typing import Literal

from pydantic import BaseModel

from ..models.outgoing_post import ChannelType

TargetKind = Literal["channel", "conversation", "person"]


class Target(BaseModel):
    # 'channel' = O/P (a real channel), 'conversation' = D/G (existing DM/group),
    # 'person' = a user you can start a DM with (no channel yet).
    kind: TargetKind
    display_name: str
    # Present for channel/conversation targets (something already postable).
    channel_id: str | None = None
    channel_type: ChannelType | None = None
    team_id: str | None = None
    team_display_name: str | None = None  # null for D/G and person
    # Present for a person target (and hydrated D conversations).
    mm_user_id: str | None = None
    username: str | None = None  # person and D(irect) conversations
    # MM last_picture_update; the frontend appends it as the avatar cache-buster.
    avatar_version: int = 0
    # Ordering hints (ms epoch). last_viewed_at drives the primary sort; within
    # the never-viewed group last_post_at is the tiebreak.
    last_viewed_at: int = 0
    last_post_at: int = 0
    # Muted by the member. A name search ranks it after its equals.
    muted: bool = False


class TargetList(BaseModel):
    items: list[Target]
