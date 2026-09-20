"""Reacting to an unread Mattermost message, without a card.

The Postvak's cheapest write: an emoji on a message you have not saved. It
lives here rather than next to the card-scoped pair in `reactions.py` because
it shares nothing with them but the two Mattermost calls. Those endpoints are
card-scoped all the way down - the card supplies the account and the channel,
and reaching one from the Postvak would mean creating a card to react, which is
exactly what a triage gesture must not do. What this endpoint does share is the
whole preamble of `mm_unread` and `mm_reply`: own the account, be a member of
the channel, and only then look at the post.

Nothing is stored on our side. There is no card, no outgoing row and no audit
event: the reaction lives in Mattermost alone.
"""

from __future__ import annotations

import uuid
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from ..coercion import as_str
from ..config import Settings
from ..integrations.mattermost import MattermostClient
from ..mm_errors import refuse_dry_run
from ..mm_ids import MM_EMOJI_NAME_PATTERN, MM_ID_PATTERN
from ..models import User
from .auth import limiter
from .deps import db_session, get_mm_client_for_card, require_user, settings_dep
from .mm_shared import map_mm_errors, membership_map, my_mm_id, require_member
from .rate_limits import RATE_LIMITED

router = APIRouter(prefix="/mm", tags=["messages"])

MmIdField = Annotated[str, Field(pattern=MM_ID_PATTERN)]
MmIdPath = Annotated[str, Path(pattern=MM_ID_PATTERN)]
MmIdQuery = Annotated[str, Query(pattern=MM_ID_PATTERN)]
EmojiPath = Annotated[str, Path(min_length=1, max_length=64, pattern=MM_EMOJI_NAME_PATTERN)]


class PostvakReaction(BaseModel):
    """`emoji` is a Mattermost emoji name (`+1`), not the character."""

    model_config = ConfigDict(extra="forbid")

    account_id: uuid.UUID
    channel_id: MmIdField
    post_id: MmIdField
    emoji: str = Field(min_length=1, max_length=64, pattern=MM_EMOJI_NAME_PATTERN)


class PostvakReactionResponse(BaseModel):
    emoji: str


async def _assert_post_in_channel(client: MattermostClient, channel_id: str, post_id: str) -> None:
    """Only reached after the membership check: a post named from outside the
    channel the caller is in must not become a reaction on it."""
    post: dict[str, Any] = await client.get_post(post_id)
    if as_str(post.get("channel_id")) != channel_id:
        raise HTTPException(status_code=400, detail="Dit bericht hoort niet bij dit kanaal.")


async def _prepare(
    session: AsyncSession,
    settings: Settings,
    user: User,
    account_id: uuid.UUID,
    channel_id: str,
    post_id: str,
) -> tuple[MattermostClient, str]:
    """Own the account, be in the channel, then confirm the post lives there.

    The ordering is the security contract, the same one the read side keeps:
    the account resolves first (404 for a wrong owner), the caller's own
    memberships decide whether this channel exists for them at all, and only
    then is the post fetched.
    """
    refuse_dry_run(settings)
    client = await get_mm_client_for_card(session, settings, user.id, account_id)
    async with map_mm_errors():
        memberships = await membership_map(client)
        require_member(memberships, channel_id)
        my_id = await my_mm_id(client)
        await _assert_post_in_channel(client, channel_id, post_id)
    return client, my_id


@router.post(
    "/reactions",
    response_model=PostvakReactionResponse,
    status_code=201,
    responses=RATE_LIMITED,
)
@limiter.limit("60/minute")
async def add_postvak_reaction(
    request: Request,
    body: PostvakReaction,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> PostvakReactionResponse:
    """React to an unread Mattermost message with an emoji.

    Account-scoped, so no card is needed and none is made: reacting is the
    cheap acknowledgement, and it leaves nothing behind in Waggle. The reaction
    is recorded as your own Mattermost user.

    The response only confirms the write arrived; it carries no count. Re-read
    the row's messages for the new totals.

    400 when the post is not in this channel, 401 when the linked token no
    longer works, 404 when the account is not yours or you are not in this
    channel, 422 on an id or emoji name that is not shaped like one, 502 when
    Mattermost cannot be reached, 503 while the server runs with
    `WAGGLE_DRY_RUN=1`. Rate limit: 60/minute.
    """
    client, my_id = await _prepare(
        session, settings, user, body.account_id, body.channel_id, body.post_id
    )
    async with map_mm_errors():
        await client.add_reaction(user_id=my_id, post_id=body.post_id, emoji_name=body.emoji)
    return PostvakReactionResponse(emoji=body.emoji)


@router.delete("/reactions/{post_id}/{emoji}", status_code=204, responses=RATE_LIMITED)
@limiter.limit("60/minute")
async def remove_postvak_reaction(
    request: Request,
    post_id: MmIdPath,
    emoji: EmojiPath,
    account_id: uuid.UUID,
    channel_id: MmIdQuery,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> None:
    """Take back one of your own reactions. 204, no body.

    Same checks as adding one. Mattermost only ever removes a reaction of the
    calling user, so this cannot clear somebody else's.

    Rate limit: 60/minute.
    """
    client, my_id = await _prepare(session, settings, user, account_id, channel_id, post_id)
    async with map_mm_errors():
        await client.remove_reaction(user_id=my_id, post_id=post_id, emoji_name=emoji)
