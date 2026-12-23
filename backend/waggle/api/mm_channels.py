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
from typing import Annotated, Any, NamedTuple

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

    A membership can outlive what Mattermost will describe (a deleted team),
    so every part that will not resolve stays empty.
    A lookup that fails outright raises.
    """
    described = await client.get_channels_with_team_names([channel_id], include_archived=True)
    resolved = described.get(channel_id)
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
        "archived": channel.archived,
    }


class _Window(NamedTuple):
    posts: list[tuple[str, dict[str, Any]]]
    has_earlier: bool
    has_later: bool
    anchor_post_id: str | None = None


async def _post_in_channel(
    client: MattermostClient, channel_id: str, post_id: str
) -> dict[str, Any]:
    """404 for every reason a post cannot be shown here, so the answer never
    tells that it exists in a channel the caller did not name."""
    try:
        post = await client.get_post(post_id)
    except httpx.HTTPStatusError as e:
        if e.response.status_code != 403:
            raise
        post = {}
    if not post or post.get("channel_id") != channel_id or post.get("delete_at"):
        raise HTTPException(status_code=404, detail="message not found")
    return post


async def _window_around(
    client: MattermostClient, channel_id: str, post_id: str, *, limit: int, crt: bool
) -> _Window:
    anchor_id = post_id
    anchor = await _post_in_channel(client, channel_id, post_id)
    root_id = as_str(anchor.get("root_id"))
    if crt and root_id:
        anchor_id = root_id
        anchor = await _post_in_channel(client, channel_id, root_id)
    before = await client.get_channel_posts(
        channel_id, before=anchor_id, per_page=limit, collapsed_threads=crt
    )
    earlier = ordered_posts(before)
    # Only a channel page carries a root's last reply and follow state, so with
    # collapsed threads the later page starts one message early and brings the
    # anchor along.
    pivot = earlier[0][0] if crt and earlier else None
    after = await client.get_channel_posts(
        channel_id,
        after=pivot or anchor_id,
        per_page=limit + 1 if pivot else limit,
        collapsed_threads=crt,
    )
    later = ordered_posts(after)
    if all(pid != anchor_id for pid, _ in later):
        later.append((anchor_id, anchor))
    return _Window(
        posts=[*earlier, *later],
        has_earlier=bool(as_str(before.get("prev_post_id"))),
        has_later=bool(as_str(after.get("next_post_id"))),
        anchor_post_id=anchor_id,
    )


async def _window(
    client: MattermostClient,
    channel_id: str,
    *,
    before_id: str | None,
    after_id: str | None,
    around_id: str | None,
    limit: int,
    crt: bool,
) -> _Window:
    if around_id:
        return await _window_around(client, channel_id, around_id, limit=limit, crt=crt)
    page = await client.get_channel_posts(
        channel_id, before=before_id, after=after_id, per_page=limit, collapsed_threads=crt
    )
    has_later = bool(before_id) or (bool(after_id) and bool(as_str(page.get("next_post_id"))))
    return _Window(
        posts=ordered_posts(page),
        has_earlier=bool(as_str(page.get("prev_post_id"))),
        has_later=has_later,
    )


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
    after_id: Annotated[str | None, Query(pattern=MM_ID_PATTERN)] = None,
    around_id: Annotated[str | None, Query(pattern=MM_ID_PATTERN)] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 30,
) -> dict[str, Any]:
    """One page of a channel or conversation, oldest message first.

    On its own it is the newest `limit` messages. With `before_id` or
    `after_id`, the `limit` messages straight before or after that one. Page
    back by handing in the id of the oldest message you hold, for as long as
    `has_earlier` is true, and forward with the newest one while `has_later`
    is. `around_id` opens the channel at a message: up to `limit` messages on
    either side of it, and the message itself, named in `anchor_post_id`. Pass
    at most one of the three.

    `channel` says what the page shows: a direct message is named after the
    other person and a group conversation after the others in it. When that
    lookup fails, the messages still come and `channel` holds an empty name and
    no team.

    With Collapsed Reply Threads on (`collapsed_threads`), replies stay out of
    `messages` and a root carries its thread's count, last reply and follow
    state. Fetch the replies from the thread endpoint. `around_id` on a reply
    then opens at its root. Only the first message of a channel, as an anchor,
    comes without the last reply and follow state. With it off, replies sit in
    `messages` in time order, each naming its root in `root_id`.

    Nothing here moves a read cursor. Shaped like the thread and Postvak
    endpoints, so one client component renders all of them. 400 for more than
    one of `before_id`, `after_id` and `around_id`, 401 when the linked token no
    longer works, 404 when the account is not yours, you are not in this
    channel, Mattermost refuses its messages or `around_id` is not a message in
    it (any more), 422 on an id that is not a Mattermost id, 502 when Mattermost
    cannot be reached or answers with something unreadable.

    Rate limit: 60/minute."""
    if sum(p is not None for p in (before_id, after_id, around_id)) > 1:
        raise HTTPException(status_code=400, detail="pass one of before_id, after_id or around_id")

    client = await get_mm_client_for_card(session, settings, user.id, account_id)

    async def reader() -> tuple[str, bool]:
        my_id = await my_mm_id(client)
        return my_id, await resolve_crt_enabled(client, my_id)

    async def posts(*, crt: bool) -> _Window:
        try:
            return await _window(
                client,
                channel_id,
                before_id=before_id,
                after_id=after_id,
                around_id=around_id,
                limit=limit,
                crt=crt,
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

        window, channel = await asyncio.gather(posts(crt=crt), header(my_id))
        users = await client.get_users_by_ids(collect_user_ids((p for _, p in window.posts), my_id))
        messages = shape_messages(
            window.posts,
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
        "has_earlier": window.has_earlier,
        "has_later": window.has_later,
        "anchor_post_id": window.anchor_post_id,
        "collapsed_threads": crt,
        "current_user": current_user,
    }
