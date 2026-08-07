"""Pydantic schemas for ConnectedAccount endpoints."""

import uuid
from typing import Any

from pydantic import BaseModel, Field, field_validator

from ..models.account import AccountProvider, AccountStatus
from ..security import normalize_mm_base_url, validate_base_url_safe
from ._types import UtcDatetime

# Token validation: allow Mattermost session tokens and personal access tokens
# (alphanumeric + a few specials). No whitespace, no control chars.
TOKEN_PATTERN = r"^[A-Za-z0-9_\-\.~+=]+$"  # noqa: S105 — regex, not a credential

_LABEL_MAX = 64


class AccountStatusResponse(BaseModel):
    id: uuid.UUID
    provider: AccountProvider
    connected: bool
    base_url: str
    # Effective display label: the user-set meta label, or the base_url host
    # as a fallback (computed server-side so the UI never has to guess).
    label: str
    status: AccountStatus | None
    status_detail: str | None
    username: str | None
    last_verified_at: UtcDatetime | None


class AccountCreate(BaseModel):
    token: str = Field(min_length=10, max_length=4096, pattern=TOKEN_PATTERN)
    base_url: str | None = Field(default=None, max_length=512)
    label: str | None = Field(default=None, max_length=_LABEL_MAX)

    @field_validator("base_url")
    @classmethod
    def _validate_base_url(cls, v: str | None) -> str | None:
        if v is None or v == "":
            return None
        return validate_base_url_safe(normalize_mm_base_url(v))

    @field_validator("label")
    @classmethod
    def _strip_label(cls, v: str | None) -> str | None:
        if v is None:
            return None
        v = v.strip()
        return v or None


class AccountUpdate(BaseModel):
    """Replace the token and/or update the label. At least one is required."""

    token: str | None = Field(default=None, min_length=10, max_length=4096, pattern=TOKEN_PATTERN)
    base_url: str | None = Field(default=None, max_length=512)
    label: str | None = Field(default=None, max_length=_LABEL_MAX)

    @field_validator("base_url")
    @classmethod
    def _validate_base_url(cls, v: str | None) -> str | None:
        if v is None or v == "":
            return None
        return validate_base_url_safe(normalize_mm_base_url(v))

    @field_validator("label")
    @classmethod
    def _strip_label(cls, v: str | None) -> str | None:
        if v is None:
            return None
        v = v.strip()
        return v or None


class AccountsResponse(BaseModel):
    accounts: list[AccountStatusResponse]
    meta: dict[str, Any] = Field(default_factory=dict)
