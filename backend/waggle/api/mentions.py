"""Mention-candidate endpoint.

Resolves @-mention autocomplete for the reply-composer. Scoped to the
Mattermost channel of the saved card so candidates stay channel-private.
"""

from __future__ import annotations

import re
import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import Settings
from ..integrations.mattermost import MattermostClient, MattermostTokenInvalidError
from ..models import Card, User
from ..models.card import CardSource
from .auth import limiter
from .deps import db_session, get_mm_client_for_card, require_user, settings_dep
from .rate_limits import RATE_LIMITED

router = APIRouter(prefix="/mm", tags=["mattermost"])

# Allowed query charset: word chars, the punctuation MM usernames /
# display-names can contain, plus space so a full-name search ("anne schuth")
# disambiguates same-first-name colleagues. Anything else -> 400.
_QUERY_PATTERN = re.compile(r"^[\w.\-+@ ]*$")
_MAX_QUERY_LEN = 64
_CANDIDATE_LIMIT = 20
_MEMBER_LIMIT = 100

# MM username charset. Resolution is a best-effort rendering aid, so an
# out-of-charset token is dropped rather than failing the whole request.
_USERNAME_PATTERN = re.compile(r"^[a-z0-9._-]{1,64}$")
_MAX_RESOLVE_NAMES = 30
# Special MM mentions are not users; never resolve them (#164 out of scope).
_SPECIAL_MENTIONS = frozenset({"here", "channel", "all"})


class MentionCandidate(BaseModel):
    id: str
    username: str
    display_name: str
    avatar_version: int


class MentionCandidatesResponse(BaseModel):
    users: list[MentionCandidate]


class ResolvedMention(BaseModel):
    user_id: str
    username: str
    display_name: str
    # Drives the click-to-open profile card. avatar_version is the MM
    # last_picture_update used as the avatar-proxy cache-buster.
    avatar_version: int = 0
    position: str = ""


class ResolveMentionsResponse(BaseModel):
    # Keyed by lowercase username; only channel-member matches are present so
    # an absent key tells the frontend to keep the literal `@username`.
    users: dict[str, ResolvedMention]


async def _require_mm_card_channel(
    session: AsyncSession, card_id: uuid.UUID, user: User
) -> tuple[Card, str]:
    card = await session.get(Card, card_id)
    if card is None or card.user_id != user.id:
        raise HTTPException(status_code=404, detail="card not found")
    if card.source != CardSource.MATTERMOST:
        raise HTTPException(status_code=400, detail="card is not a mattermost post")
    channel_id = (card.source_data or {}).get("channel_id")
    if not channel_id:
        raise HTTPException(status_code=400, detail="card missing channel_id")
    return card, channel_id


async def _mention_candidates(
    client: MattermostClient, channel_id: str, q: str
) -> MentionCandidatesResponse:
    """Channel-scoped @-mention candidates: bare `@` (empty query) -> channel
    members (recent-mention prefill), a query -> channel-member autocomplete.
    Channel visibility is enforced by MM against the caller's own token."""
    q = q.strip()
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


@router.get(
    "/cards/{card_id}/mention-candidates",
    response_model=MentionCandidatesResponse,
    responses=RATE_LIMITED,
)
@limiter.limit("60/minute")
async def mention_candidates(
    request: Request,
    card_id: uuid.UUID,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
    q: Annotated[str, Query(max_length=_MAX_QUERY_LEN)] = "",
) -> MentionCandidatesResponse:
    """Mention autocomplete scoped to a saved card's channel.

    Rate limit: 60/minute."""
    if not _QUERY_PATTERN.match(q):
        raise HTTPException(status_code=400, detail="invalid query")
    card, channel_id = await _require_mm_card_channel(session, card_id, user)
    client = await get_mm_client_for_card(session, settings, user.id, card.account_id)
    return await _mention_candidates(client, channel_id, q)


@router.get(
    "/mention-candidates",
    response_model=MentionCandidatesResponse,
    responses=RATE_LIMITED,
)
@limiter.limit("60/minute")
async def channel_mention_candidates(
    request: Request,
    account_id: uuid.UUID,
    channel_id: Annotated[str, Query(max_length=64)],
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
    q: Annotated[str, Query(max_length=_MAX_QUERY_LEN)] = "",
) -> MentionCandidatesResponse:
    """Mention autocomplete for the new-message composer, scoped to the chosen
    target channel. No saved card to scope on: the caller's own token resolves
    the members, so MM enforces channel visibility. Rate limit: 60/minute."""
    if not _QUERY_PATTERN.match(q):
        raise HTTPException(status_code=400, detail="invalid query")
    client = await get_mm_client_for_card(session, settings, user.id, account_id)
    return await _mention_candidates(client, channel_id, q)


@router.get(
    "/cards/{card_id}/resolve-mentions",
    response_model=ResolveMentionsResponse,
    responses=RATE_LIMITED,
)
@limiter.limit("60/minute")
async def resolve_mentions(
    request: Request,
    card_id: uuid.UUID,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
    names: Annotated[str, Query(max_length=2048)] = "",
) -> ResolveMentionsResponse:
    """Resolve `@username` tokens found in a card's displayed messages to
    channel-member display-names. Channel-scoped on the saved card's own
    channel (same privacy stance as mention-candidates). Best-effort: bad or
    special tokens are dropped, unknown / non-member names are simply absent
    so the frontend keeps the literal `@username`. Rate limit: 60/minute."""
    card, channel_id = await _require_mm_card_channel(session, card_id, user)
    client = await get_mm_client_for_card(session, settings, user.id, card.account_id)

    wanted: list[str] = []
    seen: set[str] = set()
    for raw in names.split(","):
        name = raw.strip().lower()
        if (
            name
            and name not in seen
            and name not in _SPECIAL_MENTIONS
            and _USERNAME_PATTERN.match(name)
        ):
            seen.add(name)
            wanted.append(name)
        if len(wanted) >= _MAX_RESOLVE_NAMES:
            break

    if not wanted:
        return ResolveMentionsResponse(users={})

    try:
        resolved = await client.resolve_channel_usernames(channel_id, wanted)
    except MattermostTokenInvalidError:
        raise HTTPException(status_code=401, detail="mattermost token invalid") from None
    except Exception as e:  # noqa: BLE001 - sanitize upstream error
        detail = f"mattermost error: {type(e).__name__}"
        raise HTTPException(status_code=502, detail=detail) from None

    return ResolveMentionsResponse(
        users={
            key: ResolvedMention(
                user_id=u.id,
                username=u.username,
                display_name=u.display_name,
                avatar_version=u.last_picture_update,
                position=u.position,
            )
            for key, u in resolved.items()
        }
    )
