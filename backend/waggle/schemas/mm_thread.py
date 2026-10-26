"""Schemas for the Mattermost thread and channel-context endpoints.

Both return the same `ThreadMessage`, because one frontend component renders
both; the message models keep their thread names as the single home for that
payload.

Everything here is a whitelist over Mattermost's own objects: only these fields
leave the backend, never a raw MM post, file or user. Mattermost's OpenAPI
declares no required property on `Post`, `FileInfo`, `Reaction` or `User`, so
the handler normalises the absent ones to `""`, `0` or `null` and the models
below require the key while allowing that empty value.
"""

from typing import Literal

from pydantic import BaseModel

AttachmentKind = Literal["image", "pdf", "other"]


class ThreadReactor(BaseModel):
    """One user behind a reaction. Also used for the requesting user."""

    # "" when MM's reaction carries no user id, or when the token check failed.
    user_id: str
    display_name: str
    username: str
    # MM last_picture_update; the frontend appends it as the avatar cache-buster.
    # Omitted by MM whenever it is 0, so never null.
    avatar_version: int = 0
    mine: bool


class ThreadReactionGroup(BaseModel):
    # MM emoji_name, custom emoji included. Deliberately unvalidated: this is a
    # read path over names MM has already accepted.
    emoji: str
    count: int
    mine: bool
    reactors: list[ThreadReactor]


class ThreadAttachment(BaseModel):
    """A file on a thread post.

    Narrower than the attachments stored on a card: `width`/`height` live only
    in `card.source_data`, and nothing reads them here.
    """

    id: str
    name: str
    # "" when MM cannot detect the type.
    mime_type: str
    size: int | None
    kind: AttachmentKind


class ThreadMessage(BaseModel):
    post_id: str
    # "" on system posts, and on posts whose author MM would not resolve.
    author_id: str
    author_username: str
    author_display_name: str
    author_avatar_version: int = 0
    # "" on system and deleted posts.
    message: str
    # ISO-8601 UTC with a +00:00 offset.
    posted_at: str
    is_root: bool
    is_saved: bool
    # The thread this post is a reply in; "" when it is not a reply.
    root_id: str = ""
    # Replies in the thread this post roots, as MM counts them. 0 on a reply,
    # and on a root without any.
    reply_count: int = 0
    # ISO-8601 UTC of the newest reply in that thread. Only a collapsed-threads
    # fetch (the Postvak) carries it; null everywhere else.
    last_reply_at: str | None = None
    # Whether you follow the thread this post roots. Only a collapsed-threads
    # fetch carries it, and MM leaves it out for a thread you were never in.
    is_following: bool | None = None
    attachments: list[ThreadAttachment]
    reactions: list[ThreadReactionGroup]


class ThreadResponse(BaseModel):
    messages: list[ThreadMessage]
    root_post_id: str
    saved_post_id: str
    current_user: ThreadReactor


class ChannelContextResponse(BaseModel):
    """A window of channel messages around a saved post."""

    messages: list[ThreadMessage]
    saved_post_id: str
    # null means "this call did not query that direction", which a cursor call
    # always is on one side. `false` would read as "nothing there".
    has_more_before: bool | None
    has_more_after: bool | None
    # null on an empty window; otherwise the cursors for the next call.
    oldest_post_id: str | None
    newest_post_id: str | None
    current_user: ThreadReactor
