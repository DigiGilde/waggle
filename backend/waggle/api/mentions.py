"""Mention-candidate endpoints.

Two kinds: `@user`, scoped to the Mattermost channel being posted in so
candidates stay channel-private, and `~channel`, across all teams. A channel
from another team carries a full URL, because MM linkifies a `~slug` against
the reader's current team only and has no team-qualified `~` syntax.
"""

from __future__ import annotations

import re
import uuid
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import Settings
from ..integrations.mattermost import MattermostClient, MattermostTokenInvalidError
from ..mm_ids import MM_ID_PATTERN
from ..models import Card, User
from ..models.card import CardSource
from ..models.outgoing_post import ChannelType
from ..services import mm_targets_service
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

MentionKind = Literal["user", "channel"]


# These lookups are POST with the typed text in the body: a query string
# would land verbatim in the uvicorn and ingress access logs.
class MentionQuery(BaseModel):
    q: str = Field(default="", max_length=_MAX_QUERY_LEN)
    kind: MentionKind = "user"


class ChannelMentionQuery(MentionQuery):
    account_id: uuid.UUID
    channel_id: str | None = Field(default=None, max_length=64)


class ResolveMentionsRequest(BaseModel):
    account_id: uuid.UUID
    channel_id: str = Field(pattern=MM_ID_PATTERN)
    names: list[Annotated[str, Field(max_length=64)]] = Field(
        default_factory=list, max_length=2 * _MAX_RESOLVE_NAMES
    )


class MentionCandidate(BaseModel):
    id: str
    username: str
    display_name: str
    avatar_version: int


class ChannelCandidate(BaseModel):
    id: str
    display_name: str
    type: str
    # The one team where a bare `~name` linkifies for the reader.
    same_team: bool
    team_display_name: str  # "" on a same-team row: only a cross-team one needs naming
    # The exact text to insert: `~slug` in the current team, else a channel URL.
    reference: str


class MentionCandidatesResponse(BaseModel):
    users: list[MentionCandidate]
    # The handler fills exactly one list; `kind` decides which.
    channels: list[ChannelCandidate] = []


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
) -> tuple[uuid.UUID, str]:
    """The card's account and channel. The account is required here so callers
    work with a real id rather than an optional one."""
    card = await session.get(Card, card_id)
    if card is None or card.user_id != user.id:
        raise HTTPException(status_code=404, detail="card not found")
    if card.source != CardSource.MATTERMOST:
        raise HTTPException(status_code=400, detail="card is not a mattermost post")
    channel_id = (card.source_data or {}).get("channel_id")
    if not channel_id:
        raise HTTPException(status_code=400, detail="card missing channel_id")
    if card.account_id is None:
        raise HTTPException(status_code=404, detail="mattermost not linked")
    return card.account_id, channel_id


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


async def _channel_candidates(
    client: MattermostClient,
    user_id: uuid.UUID,
    account_id: uuid.UUID,
    channel_id: str | None,
    q: str,
) -> MentionCandidatesResponse:
    """Served from the target-list cache, so a keystroke costs no MM request."""
    try:
        found = await mm_targets_service.get_channel_candidates(
            client, user_id, account_id, query=q, channel_id=channel_id, limit=_CANDIDATE_LIMIT
        )
    except MattermostTokenInvalidError:
        raise HTTPException(status_code=401, detail="mattermost token invalid") from None
    except Exception as e:  # noqa: BLE001 - sanitize upstream error
        detail = f"mattermost error: {type(e).__name__}"
        raise HTTPException(status_code=502, detail=detail) from None

    return MentionCandidatesResponse(
        users=[],
        channels=[
            ChannelCandidate(
                id=c.target.channel_id or "",
                display_name=c.target.display_name,
                type=(c.target.channel_type or ChannelType.OPEN).value,
                same_team=c.same_team,
                team_display_name="" if c.same_team else (c.target.team_display_name or ""),
                reference=c.reference,
            )
            for c in found
        ],
    )


async def _candidates(
    client: MattermostClient,
    user_id: uuid.UUID,
    account_id: uuid.UUID,
    channel_id: str | None,
    q: str,
    kind: MentionKind,
) -> MentionCandidatesResponse:
    if kind == "channel":
        return await _channel_candidates(client, user_id, account_id, channel_id, q)
    if channel_id is None:
        # No channel, no member list: MM has no server-wide fallback we may use.
        raise HTTPException(status_code=400, detail="channel_id required for kind=user")
    return await _mention_candidates(client, channel_id, q)


@router.post(
    "/cards/{card_id}/mention-candidates",
    response_model=MentionCandidatesResponse,
    responses=RATE_LIMITED,
)
@limiter.limit("60/minute")
async def mention_candidates(
    request: Request,
    card_id: uuid.UUID,
    body: MentionQuery,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> MentionCandidatesResponse:
    """Mention autocomplete for a reply to a saved card: `@user` members of that
    card's channel, or `~channel` across every team of the account. A channel
    candidate carries a finished `reference`: `~name` inside the card's own team,
    a channel URL outside it. POST so the typed prefix travels in the body, not
    in logged request lines.

    Rate limit: 60/minute."""
    if not _QUERY_PATTERN.match(body.q):
        raise HTTPException(status_code=400, detail="invalid query")
    account_id, channel_id = await _require_mm_card_channel(session, card_id, user)
    client = await get_mm_client_for_card(session, settings, user.id, account_id)
    return await _candidates(client, user.id, account_id, channel_id, body.q, body.kind)


@router.post(
    "/mention-candidates",
    response_model=MentionCandidatesResponse,
    responses=RATE_LIMITED,
)
@limiter.limit("60/minute")
async def channel_mention_candidates(
    request: Request,
    body: ChannelMentionQuery,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> MentionCandidatesResponse:
    """Mention autocomplete for the new-message composer: `@user` members of the
    chosen target channel, or `~channel` across every team of the account. No
    saved card to scope on: the caller's own token resolves both, so MM enforces
    channel visibility. POST so the typed prefix travels in the body, not in
    logged request lines.

    `channel_id` is required for `kind=user` (400 without it) and optional for
    `kind=channel`, which the composer offers before a recipient is picked. With
    no channel there is no current team, so every candidate comes back
    `same_team=false` and its `reference` is a URL. Rate limit: 60/minute."""
    if not _QUERY_PATTERN.match(body.q):
        raise HTTPException(status_code=400, detail="invalid query")
    client = await get_mm_client_for_card(session, settings, user.id, body.account_id)
    return await _candidates(client, user.id, body.account_id, body.channel_id, body.q, body.kind)


@router.post(
    "/resolve-mentions",
    response_model=ResolveMentionsResponse,
    responses=RATE_LIMITED,
)
@limiter.limit("60/minute")
async def resolve_mentions(
    request: Request,
    body: ResolveMentionsRequest,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> ResolveMentionsResponse:
    """Resolve `@username` tokens in the displayed messages of one channel to
    channel-member display-names: a saved card, the Postvak and Meelezen all
    render through this. Channel-scoped, on the caller's own token, so MM
    enforces channel visibility (same stance as mention-candidates).
    Best-effort: bad or special tokens are dropped, unknown / non-member names
    are simply absent so the frontend keeps the literal `@username`. POST so
    the mentioned usernames travel in the body, not in logged request lines.
    Rate limit: 60/minute."""
    client = await get_mm_client_for_card(session, settings, user.id, body.account_id)

    wanted: list[str] = []
    seen: set[str] = set()
    for raw in body.names:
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
        resolved = await client.resolve_channel_usernames(body.channel_id, wanted)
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
