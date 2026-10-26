"""Mattermost thread endpoint.

Fetches the full thread around a saved Mattermost post and returns the
messages sorted chronologically. Used by the frontend to render the card
in its full context, with a marker on the post that was originally saved.

Also owns the shaping of a Mattermost post into a `ThreadMessage`, which the
channel-context endpoint reuses so one frontend component renders both.
"""

from __future__ import annotations

import uuid
from collections.abc import Iterable
from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from ..coercion import as_int, as_str
from ..config import Settings
from ..integrations import MattermostTokenInvalidError
from ..integrations.mattermost import (
    MattermostClient,
    classify_kind,
    post_metadata,
    post_text,
    user_avatar_version,
    user_display_name,
)
from ..models import Card, User
from ..models.card import CardSource
from ..schemas.mm_thread import ThreadResponse
from .deps import db_session, get_mm_client_for_card, require_user, settings_dep

router = APIRouter(prefix="/mm", tags=["mattermost"])


_EPOCH_ISO = datetime.fromtimestamp(0, tz=UTC).isoformat()


def _posted_at(post: dict[str, Any]) -> tuple[str, int | None]:
    """Return the ISO timestamp plus the raw ms, or None when MM gave none.

    `create_at` has no `omitempty` in MM's Post, so an unset timestamp arrives
    as 0 rather than as an absent key; 0 therefore means "unknown" here, not
    1970. An unusable value must neither raise nor sort ahead of a real post.
    """
    raw = post.get("create_at")
    if isinstance(raw, int | float) and raw > 0:
        try:
            return datetime.fromtimestamp(raw / 1000, tz=UTC).isoformat(), int(raw)
        except (OverflowError, OSError, ValueError):
            pass
    return _EPOCH_ISO, None


def _last_reply_at(post: dict[str, Any]) -> str | None:
    """The newest reply's time as ISO, or None when MM sent none: it only fills
    `last_reply_at` on a collapsed-threads fetch, and leaves it out at 0."""
    raw = post.get("last_reply_at")
    if isinstance(raw, int | float) and raw > 0:
        try:
            return datetime.fromtimestamp(raw / 1000, tz=UTC).isoformat()
        except (OverflowError, OSError, ValueError):
            pass
    return None


def _extract_reactions(
    post: dict[str, Any],
    my_id: str,
    users: dict[str, dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """Group MM's `metadata.reactions` by emoji_name.

    Returns `[{emoji, count, mine, reactors}]`. `mine` is True if the current
    user reacted with that emoji. `reactors` lists each reaction's user (name
    resolved via `users`) in MM order; the frontend puts "Jij" first.
    """
    raw = post_metadata(post).get("reactions") or []
    if not isinstance(raw, list):
        return []
    umap = users or {}
    groups: dict[str, dict[str, Any]] = {}
    for rx in raw:
        if not isinstance(rx, dict):
            continue
        name = rx.get("emoji_name")
        if not isinstance(name, str) or not name:
            continue
        uid = rx.get("user_id")
        uid = uid if isinstance(uid, str) else ""
        u = umap.get(uid)
        is_mine = bool(uid) and uid == my_id
        reactor = {
            "user_id": uid,
            "display_name": user_display_name(u),
            "username": as_str(u.get("username")) if isinstance(u, dict) else "",
            "avatar_version": user_avatar_version(u),
            "mine": is_mine,
        }
        existing = groups.get(name)
        if existing is None:
            groups[name] = {"emoji": name, "count": 1, "mine": is_mine, "reactors": [reactor]}
        else:
            existing["count"] += 1
            existing["reactors"].append(reactor)
            if is_mine:
                existing["mine"] = True
    return list(groups.values())


def _extract_attachments(post: dict[str, Any]) -> list[dict[str, Any]]:
    """Extract file attachments from post metadata."""
    files = post_metadata(post).get("files") or []
    if not isinstance(files, list):
        return []
    out: list[dict[str, Any]] = []
    for f in files:
        if not isinstance(f, dict):
            continue
        fid = f.get("id")
        if not isinstance(fid, str) or not fid:
            continue
        mime = as_str(f.get("mime_type"))
        out.append(
            {
                "id": fid,
                "name": as_str(f.get("name")),
                "mime_type": mime,
                "size": f.get("size") if isinstance(f.get("size"), int) else None,
                "kind": classify_kind(mime),
            }
        )
    return out


def collect_user_ids(posts: Iterable[dict[str, Any]], extra: str = "") -> list[str]:
    """Authors plus reactors across `posts`, de-duplicated, order preserved."""
    seen: set[str] = set()
    out: list[str] = []

    def add(uid: Any) -> None:
        if isinstance(uid, str) and uid and uid not in seen:
            seen.add(uid)
            out.append(uid)

    for p in posts:
        add(p.get("user_id"))
        for rx in post_metadata(p).get("reactions") or []:
            if isinstance(rx, dict):
                add(rx.get("user_id"))
    add(extra)
    return out


def shape_messages(
    posts: Iterable[tuple[str, dict[str, Any]]],
    *,
    users: dict[str, dict[str, Any]],
    my_id: str,
    root_post_id: str | None,
    saved_post_id: str,
) -> list[dict[str, Any]]:
    """Shape `(post_id, post)` pairs into `ThreadMessage` payloads, oldest first.

    A post Mattermost gave no usable `create_at` sorts behind every dated one.
    """
    dated: list[tuple[int, int, dict[str, Any]]] = []
    for pid, p in posts:
        mm_user = users.get(p.get("user_id") or "", {})
        posted_iso, create_ms = _posted_at(p)
        dated.append(
            (
                1 if create_ms is None else 0,
                create_ms or 0,
                {
                    "post_id": pid,
                    "author_id": as_str(p.get("user_id")),
                    "author_username": as_str(mm_user.get("username")) if mm_user else "",
                    "author_display_name": user_display_name(mm_user),
                    "author_avatar_version": user_avatar_version(mm_user),
                    "message": post_text(p),
                    "posted_at": posted_iso,
                    "is_root": pid == root_post_id,
                    "is_saved": pid == saved_post_id,
                    "root_id": as_str(p.get("root_id")),
                    # Root-only: GET /posts/{id} counts by RootId, so a reply
                    # arrives carrying its whole thread's count.
                    "reply_count": 0 if p.get("root_id") else as_int(p.get("reply_count")),
                    "last_reply_at": None if p.get("root_id") else _last_reply_at(p),
                    "is_following": (
                        p["is_following"] if isinstance(p.get("is_following"), bool) else None
                    ),
                    "attachments": _extract_attachments(p),
                    "reactions": _extract_reactions(p, my_id, users),
                },
            )
        )

    dated.sort(key=lambda t: (t[0], t[1]))
    return [m for _, _, m in dated]


def current_user_payload(users: dict[str, dict[str, Any]], my_id: str) -> dict[str, Any]:
    """The requesting user as a reactor, for the frontend's optimistic entry."""
    me_user = users.get(my_id) if my_id else None
    return {
        "user_id": my_id,
        "display_name": user_display_name(me_user),
        "username": as_str(me_user.get("username")) if isinstance(me_user, dict) else "",
        "avatar_version": user_avatar_version(me_user),
        "mine": True,
    }


async def build_thread_payload(
    client: MattermostClient,
    post_id: str,
    *,
    my_id: str,
    saved_post_id: str,
    expect_channel_id: str | None = None,
) -> dict[str, Any]:
    """Fetch `post_id`'s thread and shape it into a `ThreadResponse` body.

    `saved_post_id` marks the row a card was saved from; pass "" for a thread
    that holds no saved post. `expect_channel_id` rejects a thread from another
    channel, which a caller anchored on a card wants and the card's own thread
    does not.

    Author lookup is best-effort: it failing leaves the names empty rather than
    taking the thread down with it.
    """
    try:
        thread = await client.get_thread(post_id)
    except MattermostTokenInvalidError:
        raise HTTPException(status_code=401, detail="mattermost token invalid") from None
    except Exception as e:  # noqa: BLE001 - sanitize upstream error to avoid leaking token/url
        raise HTTPException(
            status_code=502, detail=f"mattermost error: {type(e).__name__}"
        ) from None

    posts_map = thread.get("posts") or {}
    if not isinstance(posts_map, dict):
        posts_map = {}
    posts = [(pid, p) for pid, p in posts_map.items() if isinstance(p, dict)]

    if expect_channel_id is not None:
        channels = {as_str(p.get("channel_id")) for _, p in posts}
        if channels - {expect_channel_id}:
            raise HTTPException(status_code=400, detail="post is not in this card's channel")

    try:
        users = await client.get_users_by_ids(collect_user_ids((p for _, p in posts), my_id))
    except MattermostTokenInvalidError:
        raise HTTPException(status_code=401, detail="mattermost token invalid") from None
    except Exception:  # noqa: BLE001 - fallback to empty user map keeps thread rendering
        users = {}

    root_post_id: str | None = None
    for pid, p in posts:
        if not p.get("root_id"):
            root_post_id = pid
            break
    if root_post_id is None:
        order = thread.get("order") or []
        first = order[0] if isinstance(order, list) and order else None
        root_post_id = first if isinstance(first, str) else post_id

    return {
        "messages": shape_messages(
            posts,
            users=users,
            my_id=my_id,
            root_post_id=root_post_id,
            saved_post_id=saved_post_id,
        ),
        "root_post_id": root_post_id,
        "saved_post_id": saved_post_id,
        "current_user": current_user_payload(users, my_id),
    }


@router.get("/thread/{card_id}", response_model=ThreadResponse)
async def mm_thread(
    card_id: uuid.UUID,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> dict[str, Any]:
    """The whole Mattermost thread a card was saved from, oldest post first.

    Every post in the thread with its author, its attachments and its reactions
    grouped by emoji, plus `root_post_id`, `saved_post_id` (the post that became
    this card) and who the caller is on that server, so a client can tell its
    own reactions apart. Fetched live with the stored token, so it reflects
    Mattermost rather than the card's snapshot.

    Author lookup and identity are best-effort: if either fails the thread
    still comes back, with empty names. 400 for a card that is not from
    Mattermost or carries no usable post id, 401 when the linked token no
    longer works, 404 when the card is not yours, 502 when Mattermost cannot be
    reached.
    """
    # Load card; only MM cards have a thread. Verify ownership before use.
    card = await session.get(Card, card_id)
    if card is None or card.user_id != user.id:
        raise HTTPException(status_code=404, detail="card not found")
    if card.source != CardSource.MATTERMOST:
        raise HTTPException(status_code=400, detail="card is not a mattermost post")

    sd = card.source_data or {}
    client = await get_mm_client_for_card(
        session,
        settings,
        user.id,
        card.account_id,
        saved_root_id=sd.get("thread_root_id"),
    )

    # source_data is an unvalidated JSON blob: an imported card can carry
    # anything under post_id, while everything below treats it as an MM id.
    saved_post_id = sd.get("post_id")
    if not saved_post_id:
        raise HTTPException(status_code=400, detail="card missing post_id")
    if not isinstance(saved_post_id, str):
        raise HTTPException(status_code=400, detail="card post_id is not a string")

    try:
        me = await client.verify_token()
        # MMUser.id is whatever /users/me sent; the response model needs a str.
        my_id = as_str(me.id)
    except MattermostTokenInvalidError:
        raise HTTPException(status_code=401, detail="mattermost token invalid") from None
    except Exception:  # noqa: BLE001 - non-fatal: thread view still renders without my_id
        my_id = ""

    return await build_thread_payload(
        client, saved_post_id, my_id=my_id, saved_post_id=saved_post_id
    )
