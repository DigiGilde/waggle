"""Mattermost channel-context endpoint.

Returns a window of channel messages around a saved post, for cards whose post
is not part of a thread. Read-only and never persisted: the window is fetched
on request and passed straight through. The messages are shaped by
`mm_thread`, so a card renders the same either way.
"""

from __future__ import annotations

import uuid
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request
from sqlalchemy.ext.asyncio import AsyncSession

from ..coercion import as_str
from ..config import Settings
from ..integrations import MattermostTokenInvalidError
from ..models import Card, User
from ..models.card import CardSource
from ..schemas.mm_thread import ChannelContextResponse, ThreadResponse
from .auth import limiter
from .deps import db_session, get_mm_client_for_card, require_user, settings_dep
from .mm_thread import build_thread_payload, collect_user_ids, current_user_payload, shape_messages
from .rate_limits import RATE_LIMITED

router = APIRouter(prefix="/mm", tags=["mattermost"])


def _ordered_posts(page: dict[str, Any]) -> list[tuple[str, dict[str, Any]]]:
    """Posts named by `order`, in that order.

    `posts` is padded by MM with unrelated thread members, so `order` is the
    only field that describes the requested window.
    """
    order = page.get("order")
    posts = page.get("posts")
    if not isinstance(order, list) or not isinstance(posts, dict):
        return []
    out: list[tuple[str, dict[str, Any]]] = []
    for pid in order:
        p = posts.get(pid) if isinstance(pid, str) else None
        if isinstance(p, dict):
            out.append((pid, p))
    return out


@router.get(
    "/context/{card_id}",
    response_model=ChannelContextResponse,
    responses=RATE_LIMITED,
)
@limiter.limit("60/minute")
async def mm_context(
    request: Request,
    card_id: uuid.UUID,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
    before_id: Annotated[str | None, Query(max_length=64)] = None,
    after_id: Annotated[str | None, Query(max_length=64)] = None,
    limit: Annotated[int, Query(ge=1, le=20)] = 5,
) -> dict[str, Any]:
    """The messages around the post a card was saved from, oldest first.

    A window into the card's channel rather than its thread: `limit` messages
    before `before_id` or after `after_id`, defaulting to the ones straight
    around the saved post. Pass one of the two, never both. Page by handing
    back the id at the edge of what you already have. Shaped exactly like the
    thread endpoint, so a client can render both with one code path.

    Fetched live with the stored token, so it reflects Mattermost rather than
    the card's snapshot, and it shows only what that account may see. 400 for a
    card that is not from Mattermost, carries no usable post id, or asks for
    both directions at once; 401 when the linked token no longer works; 404
    when the card is not yours; 502 when Mattermost cannot be reached.

    Rate limit: 60/minute."""
    if before_id and after_id:
        raise HTTPException(status_code=400, detail="pass before_id or after_id, not both")

    card = await session.get(Card, card_id)
    if card is None or card.user_id != user.id:
        raise HTTPException(status_code=404, detail="card not found")
    if card.source != CardSource.MATTERMOST:
        raise HTTPException(status_code=400, detail="card is not a mattermost post")

    sd = card.source_data or {}
    # source_data is an unvalidated JSON blob: an imported card can carry
    # anything under these keys, while everything below treats them as MM ids.
    saved_post_id = sd.get("post_id")
    channel_id = sd.get("channel_id")
    if not isinstance(saved_post_id, str) or not saved_post_id:
        raise HTTPException(status_code=400, detail="card missing post_id")
    if not isinstance(channel_id, str) or not channel_id:
        raise HTTPException(status_code=400, detail="card missing channel_id")

    client = await get_mm_client_for_card(
        session, settings, user.id, card.account_id, saved_message=sd.get("message")
    )

    try:
        me = await client.verify_token()
        my_id = as_str(me.id)
    except MattermostTokenInvalidError:
        raise HTTPException(status_code=401, detail="mattermost token invalid") from None
    except Exception:  # noqa: BLE001 - non-fatal: the window still renders without my_id
        my_id = ""

    window_mode = not before_id and not after_id
    before_cursor = before_id or (saved_post_id if window_mode else None)
    after_cursor = after_id or (saved_post_id if window_mode else None)

    try:
        before_page = (
            await client.get_channel_posts(channel_id, before=before_cursor, per_page=limit)
            if before_cursor
            else {}
        )
        after_page = (
            await client.get_channel_posts(channel_id, after=after_cursor, per_page=limit)
            if after_cursor
            else {}
        )
        anchor = await client.get_post(saved_post_id) if window_mode else {}
    except MattermostTokenInvalidError:
        raise HTTPException(status_code=401, detail="mattermost token invalid") from None
    except Exception as e:  # noqa: BLE001 - sanitize upstream error to avoid leaking token/url
        raise HTTPException(
            status_code=502, detail=f"mattermost error: {type(e).__name__}"
        ) from None

    before_posts = _ordered_posts(before_page)
    after_posts = _ordered_posts(after_page)
    collected = [*before_posts, *after_posts]
    if anchor:
        collected.append((saved_post_id, anchor))

    try:
        users = await client.get_users_by_ids(collect_user_ids((p for _, p in collected), my_id))
    except MattermostTokenInvalidError:
        raise HTTPException(status_code=401, detail="mattermost token invalid") from None
    except Exception:  # noqa: BLE001 - fallback keeps the window rendering
        users = {}

    messages = shape_messages(
        collected,
        users=users,
        my_id=my_id,
        # A channel window has no root: every post in it stands on its own.
        root_post_id=None,
        saved_post_id=saved_post_id,
    )

    return {
        "messages": messages,
        "saved_post_id": saved_post_id,
        "has_more_before": (len(before_posts) >= limit) if before_cursor else None,
        "has_more_after": (len(after_posts) >= limit) if after_cursor else None,
        "oldest_post_id": messages[0]["post_id"] if messages else None,
        "newest_post_id": messages[-1]["post_id"] if messages else None,
        "current_user": current_user_payload(users, my_id),
    }


@router.get(
    "/context/{card_id}/thread/{post_id}",
    response_model=ThreadResponse,
    responses=RATE_LIMITED,
)
@limiter.limit("60/minute")
async def mm_context_thread(
    request: Request,
    card_id: uuid.UUID,
    post_id: Annotated[str, Path(max_length=64)],
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> dict[str, Any]:
    """The thread of any root in this card's channel window, oldest post first.

    Shaped exactly like `/mm/thread/{card_id}`, but for a post the card was not
    saved from, so `saved_post_id` is empty and no message is marked as saved.
    The card names the account whose token to spend and the channel the post has
    to be in; what that account may read is Mattermost's own decision.

    400 for a card that is not from Mattermost, carries no channel id, or names
    a post from another channel; 401 when the linked token no longer works; 404
    when the card is not yours or the thread came back empty; 502 when
    Mattermost cannot be reached.

    Rate limit: 60/minute."""
    card = await session.get(Card, card_id)
    if card is None or card.user_id != user.id:
        raise HTTPException(status_code=404, detail="card not found")
    if card.source != CardSource.MATTERMOST:
        raise HTTPException(status_code=400, detail="card is not a mattermost post")

    sd = card.source_data or {}
    channel_id = sd.get("channel_id")
    if not isinstance(channel_id, str) or not channel_id:
        raise HTTPException(status_code=400, detail="card missing channel_id")

    client = await get_mm_client_for_card(
        session, settings, user.id, card.account_id, saved_message=sd.get("message")
    )

    try:
        me = await client.verify_token()
        my_id = as_str(me.id)
    except MattermostTokenInvalidError:
        raise HTTPException(status_code=401, detail="mattermost token invalid") from None
    except Exception:  # noqa: BLE001 - non-fatal: the thread still renders without my_id
        my_id = ""

    payload = await build_thread_payload(
        client,
        post_id,
        my_id=my_id,
        saved_post_id="",
        expect_channel_id=channel_id,
    )
    if not payload["messages"]:
        raise HTTPException(status_code=404, detail="thread not found")
    return payload
