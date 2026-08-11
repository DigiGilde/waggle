"""Reactions-endpoints: add/remove emoji reactions on Mattermost posts in a card's channel."""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Path, Request
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import Settings, get_settings
from ..integrations.mattermost import (
    MattermostClient,
    MattermostTokenInvalidError,
)
from ..models import Card, User
from ..models.card import CardSource
from .auth import limiter
from .deps import db_session, get_mm_client_for_card, require_user, settings_dep
from .rate_limits import RATE_LIMITED

router = APIRouter(prefix="/cards", tags=["messages"])

# MM emoji-name charset: alphanumeric + `_`, `+`, `-`. Enforced both on the
# POST body and the DELETE path segment to prevent path-traversal via the
# URL that the MM client builds.
_EMOJI_NAME_PATTERN = r"^[A-Za-z0-9_+-]+$"


class AddReactionRequest(BaseModel):
    emoji: str = Field(min_length=1, max_length=64, pattern=_EMOJI_NAME_PATTERN)


class AddReactionResponse(BaseModel):
    emoji: str


async def _assert_post_in_card_channel(mm: MattermostClient, card: Card, post_id: str) -> None:
    """Verify post_id lives in the card's channel. Raise 403 otherwise.

    Channel scope rather than thread scope: the context view renders posts
    around the saved one, and a thread never crosses channels, so this covers
    both cases with one lookup.
    """
    channel_id = (card.source_data or {}).get("channel_id")
    if not channel_id:
        raise HTTPException(status_code=403, detail="card has no channel")
    post = await mm.get_post(post_id)
    if not post or post.get("channel_id") != channel_id:
        raise HTTPException(status_code=403, detail="post is not in this card's channel")


async def _load_mm_card_or_404(
    session: AsyncSession, card_id: uuid.UUID, user_id: uuid.UUID
) -> Card:
    """Load a card by id, verifying it belongs to user_id. Raises 404 on mismatch."""
    card = await session.get(Card, card_id)
    if card is None or card.user_id != user_id:
        raise HTTPException(status_code=404, detail="card not found")
    if card.source != CardSource.MATTERMOST:
        raise HTTPException(status_code=400, detail="card is not a Mattermost card")
    return card


@router.post(
    "/{card_id}/reactions/{post_id}",
    response_model=AddReactionResponse,
    status_code=201,
    responses=RATE_LIMITED,
)
@limiter.limit("60/minute")
async def add_reaction(
    request: Request,
    card_id: uuid.UUID,
    post_id: str,
    payload: AddReactionRequest,
    session: Annotated[AsyncSession, Depends(db_session)],
    waggle_user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> AddReactionResponse:
    """React to a post in this card's thread with an emoji.

    `emoji` is a Mattermost emoji name, not a character: `+1`, not the symbol.
    `post_id` has to be part of this card's thread, which is checked against
    Mattermost first, so an id from anywhere else answers 403. The reaction is
    recorded as your own Mattermost user.

    The response only confirms the write arrived; it carries no count. Re-read
    `GET /api/mm/thread/{card_id}` for the new totals.

    400 for a card that is not from Mattermost, 401 when the linked token no
    longer works, 404 when the card is not yours, 503 while the server runs
    with `WAGGLE_DRY_RUN=1`. Rate limit: 60/minute.
    """
    if get_settings().dry_run:
        raise HTTPException(
            status_code=503,
            detail=(
                "Backend is in read-only mode (WAGGLE_DRY_RUN=1). "
                "Mattermost write operations are disabled."
            ),
        )
    card = await _load_mm_card_or_404(session, card_id, waggle_user.id)
    mm = await get_mm_client_for_card(session, settings, waggle_user.id, card.account_id)
    await _assert_post_in_card_channel(mm, card, post_id)
    user = await mm.verify_token()

    try:
        await mm.add_reaction(user_id=user.id, post_id=post_id, emoji_name=payload.emoji)
    except MattermostTokenInvalidError as exc:
        raise HTTPException(status_code=401, detail="Mattermost token invalid") from exc

    # MM's add-reaction response doesn't include a count. Waggle's frontend
    # runs its own optimistic update and refetches the thread on settle; this
    # response only confirms the mutation reached MM.
    return AddReactionResponse(emoji=payload.emoji)


@router.delete(
    "/{card_id}/reactions/{post_id}/{emoji}",
    status_code=204,
    responses=RATE_LIMITED,
)
@limiter.limit("60/minute")
async def remove_reaction(
    request: Request,
    card_id: uuid.UUID,
    post_id: str,
    emoji: Annotated[str, Path(min_length=1, max_length=64, pattern=_EMOJI_NAME_PATTERN)],
    session: Annotated[AsyncSession, Depends(db_session)],
    waggle_user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> None:
    """Take back one of your own reactions. 204, no body.

    Same thread check as adding one: a post outside this card's thread is 403.
    Mattermost only ever removes a reaction of the calling user, so this cannot
    clear somebody else's. `emoji` is the Mattermost emoji name.

    Rate limit: 60/minute; 503 while the server runs with `WAGGLE_DRY_RUN=1`.
    """
    if get_settings().dry_run:
        raise HTTPException(
            status_code=503,
            detail=(
                "Backend is in read-only mode (WAGGLE_DRY_RUN=1). "
                "Mattermost write operations are disabled."
            ),
        )
    card = await _load_mm_card_or_404(session, card_id, waggle_user.id)
    mm = await get_mm_client_for_card(session, settings, waggle_user.id, card.account_id)
    await _assert_post_in_card_channel(mm, card, post_id)
    user = await mm.verify_token()

    try:
        await mm.remove_reaction(user_id=user.id, post_id=post_id, emoji_name=emoji)
    except MattermostTokenInvalidError as exc:
        raise HTTPException(status_code=401, detail="Mattermost token invalid") from exc
