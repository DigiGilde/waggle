"""Mattermost thread endpoint.

Fetches the full thread around a saved Mattermost post and returns the
messages sorted chronologically. Used by the frontend to render the card
in its full context, with a marker on the post that was originally saved.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import Settings
from ..integrations import MattermostTokenInvalidError
from ..integrations.mattermost import _classify_kind
from ..models import Card, User
from .deps import db_session, get_mm_client_for_card, require_user, settings_dep

router = APIRouter(prefix="/api/mm", tags=["mattermost"])


def _author_display_name(user: dict[str, Any] | None) -> str:
    if not user:
        return ""
    first = (user.get("first_name") or "").strip()
    last = (user.get("last_name") or "").strip()
    full = f"{first} {last}".strip()
    return full or (user.get("username") or "")


def _avatar_version(user: dict[str, Any] | None) -> int:
    if not user:
        return 0
    lpu = user.get("last_picture_update")
    return lpu if isinstance(lpu, int) else 0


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
    meta = post.get("metadata") or {}
    raw = meta.get("reactions") or []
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
            "display_name": _author_display_name(u),
            "username": (u.get("username") if isinstance(u, dict) else "") or "",
            "avatar_version": _avatar_version(u),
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
    meta = post.get("metadata") or {}
    files = meta.get("files") or []
    if not isinstance(files, list):
        return []
    out: list[dict[str, Any]] = []
    for f in files:
        if not isinstance(f, dict):
            continue
        fid = f.get("id")
        if not isinstance(fid, str) or not fid:
            continue
        mime = f.get("mime_type") or ""
        out.append(
            {
                "id": fid,
                "name": f.get("name") or "",
                "mime_type": mime,
                "size": f.get("size") if isinstance(f.get("size"), int) else None,
                "kind": _classify_kind(mime),
            }
        )
    return out


@router.get("/thread/{card_id}")
async def mm_thread(
    card_id: uuid.UUID,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> dict[str, Any]:
    # Load card; only MM cards have a thread. Verify ownership before use.
    card = await session.get(Card, card_id)
    if card is None or card.user_id != user.id:
        raise HTTPException(status_code=404, detail="card not found")
    # ck_cards_source enforces this at the database level; unreachable in practice.
    if card.source != "mattermost":  # pragma: no cover
        raise HTTPException(status_code=400, detail="card is not a mattermost post")

    client = await get_mm_client_for_card(session, settings, user.id, card.account_id)

    sd = card.source_data or {}
    saved_post_id = sd.get("post_id")
    if not saved_post_id:
        raise HTTPException(status_code=400, detail="card missing post_id")

    try:
        me = await client.verify_token()
        my_id = me.id
    except MattermostTokenInvalidError:
        raise HTTPException(status_code=401, detail="mattermost token invalid") from None
    except Exception:  # noqa: BLE001 - non-fatal: thread view still renders without my_id
        my_id = ""

    try:
        thread = await client.get_thread(saved_post_id)
    except MattermostTokenInvalidError:
        raise HTTPException(status_code=401, detail="mattermost token invalid") from None
    except Exception as e:  # noqa: BLE001 - sanitize upstream error to avoid leaking token/url
        # Omit stack/URL from response to avoid leaking token/base_url.
        detail = f"mattermost error: {type(e).__name__}"
        raise HTTPException(status_code=502, detail=detail) from None

    posts_map = thread.get("posts") or {}
    if not isinstance(posts_map, dict):
        posts_map = {}

    user_ids: list[str] = []
    seen_users: set[str] = set()

    def _add_uid(uid: Any) -> None:
        if isinstance(uid, str) and uid and uid not in seen_users:
            seen_users.add(uid)
            user_ids.append(uid)

    for p in posts_map.values():
        if not isinstance(p, dict):
            continue
        _add_uid(p.get("user_id"))
        meta = p.get("metadata") or {}
        for rx in meta.get("reactions") or []:
            if isinstance(rx, dict):
                _add_uid(rx.get("user_id"))
    _add_uid(my_id)

    try:
        users = await client.get_users_by_ids(user_ids)
    except MattermostTokenInvalidError:
        raise HTTPException(status_code=401, detail="mattermost token invalid") from None
    except Exception:  # noqa: BLE001 - fallback to empty user map keeps thread rendering
        # Fallback: empty user map — messages show only user_id as "author".
        users = {}

    root_post_id: str | None = None
    for pid, p in posts_map.items():
        if not isinstance(p, dict):
            continue
        if not p.get("root_id"):
            root_post_id = pid
            break
    if root_post_id is None:
        order = thread.get("order") or []
        root_post_id = order[0] if isinstance(order, list) and order else saved_post_id

    messages: list[dict[str, Any]] = []
    for pid, p in posts_map.items():
        if not isinstance(p, dict):
            continue
        mm_user = users.get(p.get("user_id") or "", {})
        create_ms = p.get("create_at") or 0
        posted_iso = datetime.fromtimestamp(create_ms / 1000, tz=UTC).isoformat()
        messages.append(
            {
                "post_id": pid,
                "author_id": p.get("user_id") or "",
                "author_username": (mm_user.get("username") if mm_user else "") or "",
                "author_display_name": _author_display_name(mm_user),
                "author_avatar_version": _avatar_version(mm_user),
                "message": p.get("message") or "",
                "posted_at": posted_iso,
                "is_root": pid == root_post_id,
                "is_saved": pid == saved_post_id,
                "attachments": _extract_attachments(p),
                "reactions": _extract_reactions(p, my_id, users),
            }
        )

    messages.sort(key=lambda m: m["posted_at"])

    me_user = users.get(my_id) if my_id else None
    current_user = {
        "user_id": my_id,
        "display_name": _author_display_name(me_user),
        "username": (me_user.get("username") if isinstance(me_user, dict) else "") or "",
        "avatar_version": _avatar_version(me_user),
        "mine": True,
    }

    return {
        "messages": messages,
        "root_post_id": root_post_id,
        "saved_post_id": saved_post_id,
        "current_user": current_user,
    }
