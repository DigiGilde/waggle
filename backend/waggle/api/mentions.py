"""Mention-candidate endpoint.

Resolves @-mention autocomplete for the reply-composer. Scoped to the
Mattermost channel of the saved card so candidates stay channel-private.
"""

from __future__ import annotations

import re
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from ..integrations.mattermost import MattermostClient, MattermostTokenInvalidError
from ..models import Card, User
from .auth import limiter
from .deps import db_session, get_mm_client_for_user, require_user

router = APIRouter(prefix="/api/mm", tags=["mattermost"])

# Allowed query charset: word chars, the punctuation MM usernames /
# display-names can contain, plus space so a full-name search ("anne schuth")
# disambiguates same-first-name colleagues. Anything else -> 400.
_QUERY_PATTERN = re.compile(r"^[\w.\-+@ ]*$")
_MAX_QUERY_LEN = 64
_CANDIDATE_LIMIT = 20
_MEMBER_LIMIT = 100


class MentionCandidate(BaseModel):
    id: str
    username: str
    display_name: str
    avatar_version: int


class MentionCandidatesResponse(BaseModel):
    users: list[MentionCandidate]


@router.get(
    "/cards/{card_id}/mention-candidates",
    response_model=MentionCandidatesResponse,
)
@limiter.limit("60/minute")
async def mention_candidates(
    request: Request,
    card_id: str,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    client: Annotated[MattermostClient, Depends(get_mm_client_for_user)],
    q: Annotated[str, Query(max_length=_MAX_QUERY_LEN)] = "",
) -> MentionCandidatesResponse:
    if not _QUERY_PATTERN.match(q):
        raise HTTPException(status_code=400, detail="invalid query")

    card = await session.get(Card, card_id)
    if card is None or card.user_id != user.id:
        raise HTTPException(status_code=404, detail="card not found")
    if card.source != "mattermost":
        raise HTTPException(status_code=400, detail="card is not a mattermost post")

    channel_id = (card.source_data or {}).get("channel_id")
    if not channel_id:
        raise HTTPException(status_code=400, detail="card missing channel_id")

    q = q.strip()
    # Bare `@` (empty query) -> channel members, so the composer can prefill
    # recently-mentioned colleagues scoped to this card's channel. Still
    # channel-private: members of the saved card's own channel only.
    try:
        if not q:
            candidates = await client.list_channel_members(channel_id, limit=_MEMBER_LIMIT)
        else:
            candidates = await client.autocomplete_users(channel_id, q, limit=_CANDIDATE_LIMIT)
    except MattermostTokenInvalidError:
        raise HTTPException(status_code=401, detail="mattermost token invalid") from None
    except Exception as e:  # noqa: BLE001 - sanitize upstream error
        detail = f"mattermost error: {type(e).__name__}"
        raise HTTPException(status_code=502, detail=detail) from None

    return MentionCandidatesResponse(
        users=[
            MentionCandidate(
                id=c.id,
                username=c.username,
                display_name=c.display_name,
                avatar_version=c.last_picture_update,
            )
            for c in candidates
        ]
    )
