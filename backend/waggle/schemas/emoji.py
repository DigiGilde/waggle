"""Schemas for the custom emoji lookup."""

from pydantic import BaseModel


class CustomEmoji(BaseModel):
    """A Mattermost custom emoji. The image comes from
    `GET /api/mm/emoji/name/{name}`, so only the name leaves the backend."""

    name: str
