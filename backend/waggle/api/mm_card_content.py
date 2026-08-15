"""Bulk pass-through of card content: fetched from Mattermost per request,
whitelisted, never stored. The refs-only card row carries routing ids; this
endpoint supplies everything a list or card view renders."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import Settings
from ..integrations.mattermost import MattermostTokenInvalidError, MMPost, user_display_name
from ..models import Card, User
from ..models.card import CardSource
from ..schemas.card_content import CardContent, CardContentRequest, CardContentResponse
from .auth import limiter
from .deps import db_session, get_mm_client_for_card, require_user, settings_dep
from .rate_limits import RATE_LIMITED

router = APIRouter(prefix="/mm", tags=["mattermost"])


def _posted_at_iso(create_at_ms: int) -> str:
    if create_at_ms <= 0:
        return ""
    return datetime.fromtimestamp(create_at_ms / 1000, tz=UTC).isoformat()


def _shape(
    post: MMPost, users: dict, channel_display: str, channel_type: str, team_name: str
) -> CardContent:
    author = users.get(post.user_id) if isinstance(users, dict) else None
    return CardContent(
        post_id=post.id,
        message=post.message,
        author_id=post.user_id,
        author_username=(author or {}).get("username", "") or "",
        author_display_name=user_display_name(author),
        author_avatar_version=int((author or {}).get("last_picture_update") or 0),
        channel_display_name=channel_display,
        channel_type=channel_type,
        team_name=team_name,
        posted_at=_posted_at_iso(post.create_at_ms),
        reply_count=post.reply_count,
        attachments=[
            {
                "id": f.id,
                "name": f.name,
                "mime_type": f.mime_type,
                "width": f.width,
                "height": f.height,
                "size": f.size,
                "kind": f.kind,
            }
            for f in post.files
        ],
    )


@router.post("/cards/content", response_model=CardContentResponse, responses=RATE_LIMITED)
@limiter.limit("60/minute")
async def cards_content(
    request: Request,
    body: CardContentRequest,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> CardContentResponse:
    """Live content for up to 200 of the caller's cards, in one round trip
    per linked server: bulk posts, bulk author names, channel names (cached
    an hour in-process). A post Mattermost no longer returns puts its card
    in `missing`. Nothing is stored. Rate limit: 60/minute."""
    rows = (
        (
            await session.execute(
                select(Card).where(
                    Card.id.in_(body.card_ids),
                    Card.user_id == user.id,
                    Card.source == CardSource.MATTERMOST,
                )
            )
        )
        .scalars()
        .all()
    )

    items: dict[str, CardContent] = {}
    missing: list[str] = []

    by_account: dict[uuid.UUID, list[Card]] = {}
    for card in rows:
        if card.account_id is None:
            missing.append(str(card.id))
            continue
        by_account.setdefault(card.account_id, []).append(card)

    for account_id, cards in by_account.items():
        client = await get_mm_client_for_card(session, settings, user.id, account_id)
        try:
            posts = await client.get_posts_bulk([c.source_id for c in cards])
            author_ids = sorted({p.user_id for p in posts.values() if p.user_id})
            authors = await client.get_users_by_ids(author_ids) if author_ids else {}
            channels: dict[str, tuple[str, str, str]] = {}
            team_names: dict[str, str] = {}
            for channel_id in sorted({p.channel_id for p in posts.values() if p.channel_id}):
                channel = await client.get_channel(channel_id)
                team = ""
                if channel and channel.team_id:
                    if channel.team_id not in team_names:
                        team_names[channel.team_id] = await client.get_team_name(channel.team_id)
                    team = team_names[channel.team_id]
                channels[channel_id] = (
                    (channel.display_name or channel.name) if channel else "",
                    channel.type if channel else "",
                    team,
                )
        except MattermostTokenInvalidError:
            raise HTTPException(status_code=401, detail="mattermost token invalid") from None
        except Exception as e:  # noqa: BLE001 - sanitize upstream error
            raise HTTPException(
                status_code=502, detail=f"mattermost error: {type(e).__name__}"
            ) from None

        for card in cards:
            post = posts.get(card.source_id)
            if post is None:
                missing.append(str(card.id))
                continue
            display, channel_type, team = channels.get(post.channel_id, ("", "", ""))
            items[str(card.id)] = _shape(post, authors, display, channel_type, team)

    return CardContentResponse(items=items, missing=missing)
