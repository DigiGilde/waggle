"""Bulk on-demand card content: the message payload a refs-only card lacks.

Whitelist over live Mattermost data, keyed by card id. A card whose post no
longer exists (deleted, channel gone, access lost) lands in `missing` - the
tombstone signal for the frontend.
"""

import uuid

from pydantic import BaseModel, ConfigDict, Field

from .card import CardAttachment


class CardContentRequest(BaseModel):
    card_ids: list[uuid.UUID] = Field(min_length=1, max_length=200)


class CardContent(BaseModel):
    model_config = ConfigDict(extra="forbid")

    post_id: str
    message: str = ""
    author_id: str = ""
    author_username: str = ""
    author_display_name: str = ""
    author_avatar_version: int = 0
    channel_display_name: str = ""
    channel_type: str = ""
    # Team display name for the breadcrumb label; "" for DM/GM channels.
    team_name: str = ""
    # ISO 8601, same convention as the thread endpoint.
    posted_at: str = ""
    reply_count: int = 0
    attachments: list[CardAttachment] = []


class CardContentResponse(BaseModel):
    # Keyed by card id (string form); a card in `missing` has no entry here.
    items: dict[str, CardContent] = Field(default_factory=dict)
    missing: list[str] = Field(default_factory=list)
