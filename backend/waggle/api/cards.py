"""Card endpoints.

The `detail` strings are Dutch: the reply composer and the notes editor render
them verbatim (ReplyComposer, CardDetailsModal). Routers whose errors the
frontend never shows keep English details.

Each one is a full sentence and ends in a full stop, unless it ends in an
interpolated value. Not "Kaart niet gevonden." - a label with a stop after it
is neither a sentence nor a label.
"""

import uuid
from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import MAX_FILE_REFS, Settings, get_settings
from ..integrations.mattermost import (
    MattermostClient,
    MattermostTokenInvalidError,
)
from ..mm_errors import RECONNECT_REQUIRED_DETAIL
from ..models import Card, User
from ..models.audit_event import AuditEventType
from ..models.card import CardSource
from ..schemas.card import CardList, CardPatch, CardRead, NotesUpdate
from ..services import audit_service, card_service
from ..services import outgoing_post_service as ops
from .auth import limiter
from .deps import (
    _ip_hash,
    db_session,
    get_mm_client_for_card,
    require_terms_accepted,
    require_user,
    settings_dep,
)

router = APIRouter(prefix="/api/cards", tags=["cards"])


class ReplyRequest(BaseModel):
    message: str
    # Local parked-file refs, not MM file_ids. One currency for both send modes: the
    # runner and this route upload refs to MM at send-time (see outgoing_post_service).
    file_refs: list[str] = Field(default_factory=list, max_length=MAX_FILE_REFS)
    # Client-generated, stable across retries of one send; forwarded to MM as
    # pending_post_id so a retry after a lost response does not double-post.
    idempotency_key: str | None = Field(
        default=None, min_length=8, max_length=64, pattern=r"^[A-Za-z0-9_-]+$"
    )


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
    has_notes: Annotated[
        bool | None,
        Query(
            description="If true, returns noted cards on any track/completion state; "
            "stage is ignored."
        ),
    ] = None,
) -> CardList:
    """List cards. If `has_notes=true`, `stage` is ignored and every card
    with a note is returned regardless of track or completion state."""
    items, total, has_more = await card_service.list_cards(
        session, user.id, stage_filter, limit, offset, has_notes=has_notes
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


@router.get("/{card_id}")
async def read_card(
    card_id: uuid.UUID,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> CardRead:
    """Return one card by id.

    The overview pages link to cards the list endpoints may not return: GET
    /api/cards caps the completed cards it includes, so a noted or long-finished
    card needs a lookup of its own.
    """
    card = await card_service.get_card(session, user.id, card_id)
    if card is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Deze kaart is niet gevonden."
        )
    return CardRead.from_card(card)


@router.patch("/{card_id}")
async def patch_card(
    card_id: uuid.UUID,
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
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Deze kaart is niet gevonden."
        )
    await session.commit()
    if body.track is not None:
        await card_service.renumber_column_if_needed(session, user.id, card.track)
        await session.commit()
    return CardRead.from_card(card)


@router.post("/{card_id}/mark-viewed")
async def mark_viewed(
    card_id: uuid.UUID,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> CardRead:
    card = await card_service.mark_viewed(session, user.id, card_id)
    if card is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Deze kaart is niet gevonden."
        )
    await session.commit()
    return CardRead.from_card(card)


@router.put("/{card_id}/notes")
async def update_notes(
    card_id: uuid.UUID,
    body: NotesUpdate,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> CardRead:
    card = await card_service.update_notes(session, user.id, card_id, body.notes)
    if card is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Deze kaart is niet gevonden."
        )
    await session.commit()
    return CardRead.from_card(card)


@router.post("/{card_id}/retry-cleanup")
async def retry_cleanup(
    card_id: uuid.UUID,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> CardRead:
    """Reset cleanup state so the next sync retries the MM unsave."""
    card = await card_service.retry_cleanup(session, user.id, card_id)
    if card is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Deze kaart is niet gevonden."
        )
    await session.commit()
    return CardRead.from_card(card)


@router.post("/{card_id}/cancel-cleanup")
@limiter.limit("60/minute")
async def cancel_cleanup(
    request: Request,
    card_id: uuid.UUID,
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
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Deze kaart is niet gevonden."
        )
    if result == "expired":
        raise HTTPException(
            status_code=status.HTTP_410_GONE, detail="Te laat: het opruimen is al gestart."
        )
    await session.commit()
    return CardRead.from_card(result)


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
    card_id: uuid.UUID,
    payload: ReplyRequest,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> ReplyResponse:
    if get_settings().dry_run:
        raise HTTPException(
            status_code=503,
            detail=(
                "De server staat in read-only-modus (WAGGLE_DRY_RUN=1). "
                "Schrijfacties naar Mattermost zijn uitgeschakeld."
            ),
        )

    card = await session.get(Card, card_id)
    if card is None or card.user_id != user.id:
        raise HTTPException(status_code=404, detail="Deze kaart is niet gevonden.")
    if card.source != CardSource.MATTERMOST:
        raise HTTPException(status_code=400, detail="Deze kaart komt niet uit Mattermost.")
    mm = await get_mm_client_for_card(session, settings, user.id, card.account_id)

    channel_id = (card.source_data or {}).get("channel_id")
    if not channel_id:
        raise HTTPException(
            status_code=409, detail="Deze kaart heeft geen kanaal; antwoorden kan niet."
        )

    # Validate ownership and build the files payload in one place - a ref belonging to
    # someone else raises the same 400 as one that does not exist.
    try:
        files = ops._file_entries_from_refs(payload.file_refs, user.id)
    except ops.FileRefMissingError as exc:
        raise HTTPException(
            status_code=400, detail=f"Deze bijlage is niet gevonden: {exc}"
        ) from exc

    root_id = await _resolve_thread_root(card, mm, session)

    try:
        file_ids = await ops.upload_files_to_mm(mm, channel_id, files, user.id)
        post = await mm.create_post(
            channel_id=channel_id,
            message=payload.message,
            root_id=root_id,
            file_ids=file_ids,
            pending_post_id=payload.idempotency_key,
        )
    except MattermostTokenInvalidError as exc:
        raise HTTPException(status_code=401, detail=RECONNECT_REQUIRED_DETAIL) from exc
    except ops.FileMissingOnDiskError as exc:
        raise HTTPException(
            status_code=400, detail=f"Deze bijlage staat niet meer op de server: {exc}"
        ) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    if files:
        await audit_service.emit_event(
            session,
            AuditEventType.OUTGOING_ATTACHMENT_SENT,
            {"count": len(files), "channel_id": channel_id, "mode": "reply"},
            user_id=user.id,
            ip_hash=_ip_hash(request, settings.secret_key.get_secret_value()),
        )
    # The reply is out; free the refs it used, unless a draft or scheduled row still
    # holds one (edit-then-reply can share a ref). Same rule as the runner and wipe_done.
    await ops._delete_orphan_refs(session, {f["ref"] for f in files}, user.id)
    await session.commit()

    return ReplyResponse(post_id=post.id, created_at=post.create_at_ms)
