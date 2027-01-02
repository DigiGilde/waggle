"""The channel pages: the messages of one channel or conversation, by page, and
the caller's own sidebar arrangement for the overview.

Read-only, and nothing here moves a read cursor: opening a channel in Waggle
leaves it exactly as unread as it was. Account-scoped like the Postvak, and a
requested channel id is checked against the caller's own memberships before any other
lookup names it.
"""

from __future__ import annotations

import asyncio
import uuid
from typing import Annotated, Any

import httpx
import structlog
from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request
from sqlalchemy.ext.asyncio import AsyncSession

from ..coercion import as_str
from ..config import Settings
from ..integrations import MattermostTokenInvalidError
from ..integrations.mattermost import MattermostClient, MMChannelBrief
from ..mm_errors import RECONNECT_REQUIRED_DETAIL
from ..mm_ids import MM_ID_PATTERN
from ..models import User
from ..models.outgoing_post import ChannelType
from ..schemas.mm_channel import ChannelPostsResponse
from ..schemas.mm_sidebar import Sidebar
from ..services import mm_targets_service
from ..services.unread_service import resolve_crt_enabled
from .auth import limiter
from .deps import db_session, get_mm_client_for_card, require_user, settings_dep
from .mm_context import ordered_posts
from .mm_shared import channel_labels, map_mm_errors, membership_map, my_mm_id, require_member
from .mm_thread import collect_user_ids, current_user_payload, shape_messages
from .rate_limits import RATE_LIMITED

router = APIRouter(prefix="/mm", tags=["mattermost"])
log = structlog.get_logger(__name__)


@router.get("/sidebar", response_model=Sidebar, responses=RATE_LIMITED)
@limiter.limit("60/minute")
async def mm_sidebar(
    request: Request,
    account_id: uuid.UUID,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> Sidebar:
    """How you arranged your teams and channels in Mattermost on one linked server.

    `team_order` is the order you dragged your teams into: empty when you never
    did, and it can name teams you have left or miss teams you joined later.
    `teams` holds every team you are in, each with its sidebar categories in your
    own order. Direct messages are left out as a category. The favorites of a
    team can hold direct and group conversations too.

    `sorting` says how to order the channels of a category: `alpha` puts muted
    channels last and then goes by name, `recent` puts the newest post first and
    `manual` follows `channel_ids`. The channels themselves come from
    `GET /api/mm/targets`, so an id that is not in there can be skipped.

    Cached per account for five minutes. Nothing here moves a read cursor. 401
    when the linked token no longer works, 404 when the account is not yours, 502
    when Mattermost cannot be reached.

    Rate limit: 60/minute."""
    # Owner check first, so a cache hit never bypasses authorization.
    client = await get_mm_client_for_card(session, settings, user.id, account_id)
    try:
        return await mm_targets_service.get_sidebar(client, user.id, account_id)
    except MattermostTokenInvalidError:
        raise HTTPException(status_code=401, detail=RECONNECT_REQUIRED_DETAIL) from None
    # Not map_mm_errors: it passes a 404 on, which here means "not your account".
    except Exception as e:  # noqa: BLE001 - sanitize upstream error
        raise HTTPException(
            status_code=502, detail=f"Mattermost gaf een fout terug ({type(e).__name__})."
        ) from None


def _channel_type(raw: str) -> ChannelType:
    try:
        return ChannelType(raw)
    except ValueError:
        return ChannelType.OPEN


def _blank_header(channel_id: str) -> dict[str, Any]:
    return {
        "channel_id": channel_id,
        "channel_type": ChannelType.OPEN,
        "display_name": "",
        "team_id": None,
    }


async def _header(
    client: MattermostClient,
    channel_id: str,
    my_id: str,
    *,
    user_id: uuid.UUID,
    account_id: uuid.UUID,
) -> dict[str, Any]:
    """Name, kind and team of a channel the caller is a member of.

    A membership can outlive what Mattermost will describe (an archived
    channel, a deleted team), so every part that will not resolve stays empty.
    A lookup that fails outright raises.
    """
    resolved = (await client.get_channels_with_team_names([channel_id])).get(channel_id)
    if resolved is None:
        return _blank_header(channel_id)
    channel, team_display_name = resolved
    brief = MMChannelBrief(
        id=channel.id,
        type=channel.type,
        display_name=channel.display_name,
        name=channel.name,
        team_id=channel.team_id,
    )
    labels, participants = await channel_labels(
        client, [brief], my_id, user_id=user_id, account_id=account_id
    )
    # The lookup above cached the team, so the slug costs no call of its own.
    team_slug = await client.get_team_slug(channel.team_id) if team_display_name else ""
    return {
        "channel_id": channel_id,
        "channel_type": _channel_type(channel.type),
        "display_name": labels[channel_id],
        "participant_ids": participants.get(channel_id, []),
        "team_id": channel.team_id or None,
        "team_display_name": team_display_name or None,
        "team_name": team_slug or None,
    }


@router.get(
    "/channels/{channel_id}/posts",
    response_model=ChannelPostsResponse,
    responses=RATE_LIMITED,
)
@limiter.limit("60/minute")
async def mm_channel_posts(
    request: Request,
    channel_id: Annotated[str, Path(pattern=MM_ID_PATTERN)],
    account_id: uuid.UUID,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
    before_id: Annotated[str | None, Query(pattern=MM_ID_PATTERN)] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 30,
) -> dict[str, Any]:
    """One page of a channel or conversation, oldest message first.

    Without `before_id` it is the newest `limit` messages. With it, the `limit`
    messages straight before that one. Page back by handing in the id of the
    oldest message you hold, for as long as `has_earlier` is true. `channel`
    says what the page shows: a direct message is named after the other person
    and a group conversation after the others in it. When that lookup fails, the
    messages still come and `channel` holds an empty name and no team.

    With Collapsed Reply Threads on (`collapsed_threads`), replies stay out of
    `messages` and a root carries its thread's count, last reply and follow
    state. Fetch the replies from the thread endpoint. With it off, replies sit
    in `messages` in time order, each naming its root in `root_id`.

    Nothing here moves a read cursor. Shaped like the thread and Postvak
    endpoints, so one client component renders all of them. 401 when the linked
    token no longer works, 404 when the account is not yours, you are not in
    this channel or Mattermost refuses its messages, 422 on an id that is not a
    Mattermost id, 502 when Mattermost cannot be reached or answers with
    something unreadable.

    Rate limit: 60/minute."""
    client = await get_mm_client_for_card(session, settings, user.id, account_id)

    async def reader() -> tuple[str, bool]:
        my_id = await my_mm_id(client)
        return my_id, await resolve_crt_enabled(client, my_id)

    async def posts(*, crt: bool) -> dict[str, Any]:
        try:
            return await client.get_channel_posts(
                channel_id, before=before_id, per_page=limit, collapsed_threads=crt
            )
        except httpx.HTTPStatusError as e:
            if e.response.status_code in (403, 404):
                raise HTTPException(status_code=404, detail="channel not found") from None
            raise

    async def header(my_id: str) -> dict[str, Any]:
        try:
            return await _header(client, channel_id, my_id, user_id=user.id, account_id=account_id)
        except MattermostTokenInvalidError:
            raise
        except Exception as e:  # noqa: BLE001 - a missing name must not cost the messages
            log.warning("mm_channel_header_failed", error=type(e).__name__)
            return _blank_header(channel_id)

    async with map_mm_errors():
        # Neither of these names the channel. Everything after the check may.
        (my_id, crt), memberships = await asyncio.gather(reader(), membership_map(client))
        require_member(memberships, channel_id)

        page, channel = await asyncio.gather(posts(crt=crt), header(my_id))
        collected = ordered_posts(page)
        users = await client.get_users_by_ids(collect_user_ids((p for _, p in collected), my_id))
        messages = shape_messages(
            collected,
            users=users,
            my_id=my_id,
            # A channel window has no root: every post in it stands on its own.
            root_post_id=None,
            saved_post_id="",
        )
        current_user = current_user_payload(users, my_id)

    return {
        "channel": channel,
        "messages": messages,
        "has_earlier": bool(as_str(page.get("prev_post_id"))),
        "collapsed_threads": crt,
        "current_user": current_user,
    }
