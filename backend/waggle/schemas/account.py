"""Pydantic schemas for ConnectedAccount endpoints."""

from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

from ..security import validate_base_url_safe
from ._types import UtcDatetime

# Token validation: allow Mattermost session tokens and personal access tokens
# (alphanumeric + a few specials). No whitespace, no control chars.
TOKEN_PATTERN = r"^[A-Za-z0-9_\-\.~+=]+$"  # noqa: S105 — regex, not a credential


class AccountStatus(BaseModel):
    provider: Literal["mattermost"]
    connected: bool
    status: Literal["ok", "expired", "error"] | None
    status_detail: str | None
    username: str | None
    last_verified_at: UtcDatetime | None


class TokenSet(BaseModel):
    token: str = Field(min_length=10, max_length=4096, pattern=TOKEN_PATTERN)
    base_url: str | None = Field(default=None, max_length=512)

    @field_validator("base_url")
    @classmethod
    def validate_base_url(cls, v: str | None) -> str | None:
        return validate_base_url_safe(v)


class AccountsResponse(BaseModel):
    accounts: list[AccountStatus]
    meta: dict[str, Any] = Field(default_factory=dict)
