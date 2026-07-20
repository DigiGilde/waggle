"""Card endpoints."""

from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile, status
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import Settings, get_settings
from ..integrations.mattermost import (
    MattermostClient,
    MattermostFileTooLargeError,
    MattermostTokenInvalidError,
)
from ..models import Card, User
from ..schemas.card import CardList, CardPatch, CardRead, NotesUpdate
from ..services import card_service
from ..units import mb
from .auth import limiter
from .deps import (
    db_session,
    get_mm_client_for_card,
    require_terms_accepted,
    require_user,
    settings_dep,
)

router = APIRouter(prefix="/api/cards", tags=["cards"])

MAX_FILE_BYTES = 55 * 1024 * 1024  # MM default 50 MB + multipart overhead
_TOO_LARGE_DETAIL = f"file exceeds {mb(MAX_FILE_BYTES)} MB limit"


class FileUploadResponse(BaseModel):
    file_id: str
    name: str
    size: int | None
    mime: str


class ReplyRequest(BaseModel):
    message: str
    file_ids: list[str] = []


class ReplyResponse(BaseModel):
    post_id: str
    created_at: int


@router.get("")
async def list_cards(
    user: Annotated[User, Depends(require_terms_accepted)],
    session: Annotated[AsyncSession, Depends(db_session)],
    stage_filter: Annotated[
        Literal["doe-nu", "backlog", "nieuw", "voltooid"] | None, Query(alias="stage")
    ] = None,
    limit: Annotated[int | None, Query(ge=1, le=200)] = None,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> CardList:
    items, total, has_more = await card_service.list_cards(
        session, user.id, stage_filter, limit, offset
    )
    now = datetime.now(UTC)
    return CardList(
        items=[CardRead.from_card(c, now) for c in items],
        total=total,
        has_more=has_more,
    )


@router.get("/reading-list")
async def list_reading_list(
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
    read: Annotated[Literal["all", "read", "unread"], Query()] = "all",
) -> CardList:
    """Return reading-list cards (track='reading_list'), optionally filtered."""
    items = await card_service.list_reading_list(session, user.id, read)
    now = datetime.now(UTC)
    return CardList(
        items=[CardRead.from_card(c, now) for c in items],
        total=len(items),
        has_more=False,
    )


@router.patch("/{card_id}")
async def patch_card(
    card_id: str,
    body: CardPatch,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> CardRead:
    # model_fields_set contains all fields explicitly present in the request
    # (including fields explicitly set to None) — required to distinguish
    # "clear field" from "field unchanged".
    started_at_set = "started_at" in body.model_fields_set
    completed_at_set = "completed_at" in body.model_fields_set
    bubble_up_set = "bubble_up_at" in body.model_fields_set
    viewed_at_set = "viewed_at" in body.model_fields_set
    card = await card_service.patch_card(
        session,
        user.id,
        card_id,
        body.track,
        body.position,
        started_at_set=started_at_set,
        new_started_at=body.started_at,
        completed_at_set=completed_at_set,
        new_completed_at=body.completed_at,
        bubble_up_at_set=bubble_up_set,
        new_bubble_up_at=body.bubble_up_at,
        viewed_at_set=viewed_at_set,
        new_viewed_at=body.viewed_at,
    )
    if card is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="card not found")
    await session.commit()
    if body.track is not None:
        await card_service.renumber_column_if_needed(session, user.id, card.track)
        await session.commit()
    return CardRead.from_card(card)


@router.post("/{card_id}/mark-viewed")
async def mark_viewed(
    card_id: str,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> CardRead:
    card = await card_service.mark_viewed(session, user.id, card_id)
    if card is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="card not found")
    await session.commit()
    return CardRead.from_card(card)


@router.put("/{card_id}/notes")
async def update_notes(
    card_id: str,
    body: NotesUpdate,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> CardRead:
    card = await card_service.update_notes(session, user.id, card_id, body.notes)
    if card is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="card not found")
    await session.commit()
    return CardRead.from_card(card)


@router.post("/{card_id}/retry-cleanup")
async def retry_cleanup(
    card_id: str,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> CardRead:
    """Reset cleanup state so the next sync retries the MM unsave."""
    card = await card_service.retry_cleanup(session, user.id, card_id)
    if card is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="card not found")
    await session.commit()
    return CardRead.from_card(card)


@router.post("/{card_id}/cancel-cleanup")
@limiter.limit("60/minute")
async def cancel_cleanup(
    request: Request,
    card_id: str,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> CardRead:
    """Cancel a scheduled MM cleanup during the undo window.

    410 Gone if the window has expired (tick-loop already started or
    finished). 404 if the card doesn't exist. 200 with the restored card
    body otherwise.
    """
    result = await card_service.cancel_cleanup(session, user.id, card_id)
    if result is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="card not found")
    if result == "expired":
        raise HTTPException(status_code=status.HTTP_410_GONE, detail="cleanup window expired")
    await session.commit()
    return CardRead.from_card(result)


@router.post("/{card_id}/files", status_code=201)
@limiter.limit("30/minute")
async def upload_reply_file(
    request: Request,
    card_id: str,
    file: Annotated[UploadFile, File(...)],
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> FileUploadResponse:
    """Upload a single file to MM for later attachment to a reply post."""
    if get_settings().dry_run:
        raise HTTPException(
            status_code=503,
            detail=(
                "Backend is in read-only mode (WAGGLE_DRY_RUN=1). "
                "Mattermost write operations are disabled."
            ),
        )
    card = await session.get(Card, card_id)
    if card is None or card.user_id != user.id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="card not found")
    if card.source != "mattermost":
        raise HTTPException(status_code=400, detail="card is not a Mattermost card")
    mm = await get_mm_client_for_card(session, settings, user.id, card.account_id)

    channel_id = (card.source_data or {}).get("channel_id")
    if not channel_id:
        raise HTTPException(status_code=409, detail="card missing channel_id")

    cl_header = request.headers.get("content-length")
    if cl_header is not None:
        try:
            if int(cl_header) > MAX_FILE_BYTES:
                raise HTTPException(status_code=413, detail=_TOO_LARGE_DETAIL)
        except ValueError:
            pass
    if file.size is not None and file.size > MAX_FILE_BYTES:
        raise HTTPException(status_code=413, detail=_TOO_LARGE_DETAIL)

    content = await file.read()
    if len(content) > MAX_FILE_BYTES:
        raise HTTPException(status_code=413, detail=_TOO_LARGE_DETAIL)

    try:
        info = await mm.upload_file(
            channel_id=channel_id,
            filename=file.filename or "upload.bin",
            content=content,
        )
    except MattermostTokenInvalidError as exc:
        raise HTTPException(status_code=401, detail="Mattermost token invalid") from exc
    except MattermostFileTooLargeError as exc:
        raise HTTPException(status_code=413, detail=str(exc)) from exc

    return FileUploadResponse(
        file_id=info.id,
        name=info.name,
        size=info.size,
        mime=info.mime_type,
    )


async def _resolve_thread_root(card: Card, mm: MattermostClient, session: AsyncSession) -> str:
    """Return the cached thread_root_id on the card; fetch and persist if missing."""
    if card.thread_root_id:
        return card.thread_root_id

    thread = await mm.get_thread(card.source_id)
    order = thread.get("order") or []
    posts = thread.get("posts") or {}
    root_id: str | None = None
    for pid in order:
        p = posts.get(pid) or {}
        if not p.get("root_id"):
            root_id = pid
            break
    if root_id is None:
        root_id = card.source_id
    card.thread_root_id = root_id
    await session.commit()
    return root_id


@router.post("/{card_id}/reply", status_code=201)
@limiter.limit("30/minute")
async def create_reply(
    request: Request,
    card_id: str,
    payload: ReplyRequest,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> ReplyResponse:
    if get_settings().dry_run:
        raise HTTPException(
            status_code=503,
            detail=(
                "Backend is in read-only mode (WAGGLE_DRY_RUN=1). "
                "Mattermost write operations are disabled."
            ),
        )
    if len(payload.file_ids) > 5:
        raise HTTPException(status_code=400, detail="max 5 file_ids per post")

    card = await session.get(Card, card_id)
    if card is None or card.user_id != user.id:
        raise HTTPException(status_code=404, detail="card not found")
    if card.source != "mattermost":
        raise HTTPException(status_code=400, detail="card is not a Mattermost card")
    mm = await get_mm_client_for_card(session, settings, user.id, card.account_id)

    channel_id = (card.source_data or {}).get("channel_id")
    if not channel_id:
        raise HTTPException(status_code=409, detail="card missing channel_id")

    root_id = await _resolve_thread_root(card, mm, session)

    try:
        post = await mm.create_post(
            channel_id=channel_id,
            message=payload.message,
            root_id=root_id,
            file_ids=list(payload.file_ids),
        )
    except MattermostTokenInvalidError as exc:
        raise HTTPException(status_code=401, detail="Mattermost token invalid") from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return ReplyResponse(post_id=post.id, created_at=post.create_at_ms)
