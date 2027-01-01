"""Card endpoints.

The `detail` strings are Dutch: the reply composer and the notes editor render
them verbatim (ReplyComposer, CardDetailsModal). Routers whose errors the
frontend never shows keep English details.

Each one is a full sentence and ends in a full stop, unless it ends in an
interpolated value. Not "Kaart niet gevonden." - a label with a stop after it
is neither a sentence nor a label.
"""

import contextlib
import uuid
from datetime import UTC, datetime
from typing import Annotated, Literal, Self

import structlog
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy.ext.asyncio import AsyncSession

from ..coercion import as_str
from ..config import MAX_FILE_REFS, Settings
from ..integrations.mattermost import (
    MattermostClient,
    MattermostError,
    MattermostTokenInvalidError,
)
from ..mm_errors import RECONNECT_REQUIRED_DETAIL, http_from_mm_error, refuse_dry_run
from ..mm_ids import MM_ID_PATTERN
from ..models import Card, User
from ..models.audit_event import AuditEventType
from ..models.card import CardSource, CardTrack
from ..models.outgoing_post import OutgoingDestination
from ..schemas._types import UtcDatetime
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
from .rate_limits import RATE_LIMITED

log = structlog.get_logger(__name__)

router = APIRouter(prefix="/cards", tags=["cards"])

# Replying posts to Mattermost, so it reads under "messages" next to the
# other sends. A second router because a route-level tag is added to the
# router's, never replaces it.
reply_router = APIRouter(prefix="/cards", tags=["messages"])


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
    # 'channel' posts as a new message in the card's channel instead of into
    # the saved message's thread.
    destination: OutgoingDestination = OutgoingDestination.THREAD


class ReplyResponse(BaseModel):
    post_id: str
    created_at: int


class PromoteRequest(BaseModel):
    """Promote one Mattermost message to a card, with its destination.

    `stage` belongs to the task list and only to it: the reading list has one
    place to arrive, so a stage there is a caller that thinks it is somewhere
    else and gets a 422 rather than a silently ignored field. `bubble_up_at`
    is the same restriction: a future time to hide the card at, task list
    only, and it must actually be in the future.
    """

    model_config = ConfigDict(extra="forbid")

    account_id: uuid.UUID
    channel_id: Annotated[str, Field(pattern=MM_ID_PATTERN)]
    post_id: Annotated[str, Field(pattern=MM_ID_PATTERN)]
    track: CardTrack
    stage: Literal["doe-nu", "backlog"] | None = None
    bubble_up_at: UtcDatetime | None = None

    @model_validator(mode="after")
    def _stage_belongs_to_the_task_list(self) -> Self:
        if self.track == CardTrack.TODO and self.stage is None:
            raise ValueError("kies 'doe-nu' of 'backlog' voor de takenlijst")
        if self.track == CardTrack.READING_LIST and self.stage is not None:
            raise ValueError("de leeslijst kent geen stadium")
        if self.track == CardTrack.READING_LIST and self.bubble_up_at is not None:
            raise ValueError("de leeslijst kent geen bubble-up")
        if self.bubble_up_at is not None and self.bubble_up_at <= datetime.now(UTC):
            raise ValueError("bubble_up_at moet in de toekomst liggen")
        return self


class PromoteResponse(BaseModel):
    card: CardRead
    # False when a card for this post already existed and was revived.
    created: bool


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
    """Cards on the `todo` track, ordered by `position`.

    Without `stage` that is every unfinished card plus the fifty most recently
    completed ones. `stage` narrows to one column: `nieuw` (no choice made yet),
    `backlog` (chosen for later, not started), `doe-nu` (started, not finished) or
    `voltooid` (finished, newest first). `limit` and `offset` page the result;
    `total` is the unpaged count and `has_more` says whether more remain.

    `has_notes=true` asks a different question and ignores `stage`: every card
    carrying a note, on any track and in any state.

    Reading-list cards are not in here - see `GET /api/cards/reading-list`.
    403 until the terms of service are accepted.
    """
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
    """The reading list: cards on the `reading_list` track, in one page.

    `read` filters on whether the card has been read: `all` (default), `read`
    or `unread`. No paging - `total` is the length of `items` and `has_more` is
    always false.
    """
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


async def _resave_in_mattermost(
    session: AsyncSession, settings: Settings, user: User, card: Card
) -> None:
    """Save the card's post again, because the card just became active.

    Failure is logged and swallowed: the user moved a card and that move has to
    land. The two sides stay diverged until the next promote or a manual save,
    which is the state this hook improves on rather than guarantees away.
    """
    try:
        mm = await get_mm_client_for_card(session, settings, user.id, card.account_id)
        me = await mm.verify_token()
        await mm.save_post(as_str(me.id), card.source_id)
    except Exception as exc:  # noqa: BLE001 - a failed save must not fail the move
        log.warning("card_resave_failed", card_id=str(card.id), error=type(exc).__name__)


@router.patch("/{card_id}")
async def patch_card(
    card_id: uuid.UUID,
    body: CardPatch,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> CardRead:
    # model_fields_set contains all fields explicitly present in the request
    # (including fields explicitly set to None) — required to distinguish
    # "clear field" from "field unchanged".
    """Move a card, or set one of its timestamps.

    A field left out of the body is unchanged; a field sent as null is cleared.
    That distinction is the whole point of this route: `completed_at: null`
    reopens a card, while omitting it leaves it finished.

    `track` moves the card between todo and the reading list, and
    `position` orders it within its column. Positions are integers spaced 100
    apart; to drop a card between two others send the midpoint, and the server
    renumbers the column when the gaps run out.

    `started_at`, `completed_at` and `viewed_at` are the stage the card shows
    as; `bubble_up_at` is a moment in the future at which it resurfaces.
    404 when the card is not yours. Returns the card as it now stands.
    """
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
        on_resurrect=lambda c: _resave_in_mattermost(session, settings, user, c),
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
    # A reorder patch carries only `position`, so the track comes from the
    # stored card. renumber_column_if_needed decides for itself whether the
    # column needs redistributing.
    if body.track is not None or body.position is not None:
        await card_service.renumber_column_if_needed(session, user.id, card.track)
        await session.commit()
    return CardRead.from_card(card)


@router.post("/{card_id}/mark-viewed")
async def mark_viewed(
    card_id: uuid.UUID,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> CardRead:
    """Record that a choice was made for a card, which moves it out of Nieuw.

    It stamps `viewed_at` when that is empty, or older than a bubble up that has
    come due since. `PATCH /api/cards/{card_id}`
    with `viewed_at: null` puts it back. 404 when the card is not yours.
    """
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
    """Replace a card's notes. Send `""` to clear them.

    Notes are free text, at most 50 000 characters, and they are yours alone:
    nothing is written back to Mattermost. This is a full replacement, not a
    patch. 404 when the card is not yours.
    """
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


@router.post("/{card_id}/cancel-cleanup", responses=RATE_LIMITED)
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
    body otherwise. Rate limit: 60/minute.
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


@reply_router.post("/{card_id}/reply", status_code=201, responses=RATE_LIMITED)
@limiter.limit("30/minute")
async def create_reply(
    request: Request,
    card_id: uuid.UUID,
    payload: ReplyRequest,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> ReplyResponse:
    """Post a reply to this card, right now.

    Sent under your own Mattermost token, into the channel the card came
    from. With `destination=thread` (the default) it is threaded under the
    card's root post; with `destination=channel` it is a new message in that
    channel, not a reply. `file_refs` are refs from
    `POST /api/outgoing-files`, not Mattermost file ids; they are uploaded as
    part of the send and released afterwards. An `idempotency_key` (8 to 64
    url-safe characters) is passed to Mattermost as the pending-post id, so a
    retry inside its dedupe window does not post twice.

    Answers the new post's id and the moment it was created, in milliseconds.

    400 for a card that is not from Mattermost, a ref that is not yours, or
    bytes that have gone from disk; 401 when the linked token no longer works;
    404 when the card is not yours; 409 when the card records no channel;
    503 while the server runs with `WAGGLE_DRY_RUN=1`. Rate limit: 30/minute.
    """
    refuse_dry_run(settings)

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

    root_id = (
        None
        if payload.destination is OutgoingDestination.CHANNEL
        else await _resolve_thread_root(card, mm, session)
    )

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
            {
                "count": len(files),
                "channel_id": channel_id,
                "mode": (
                    "channel" if payload.destination is OutgoingDestination.CHANNEL else "reply"
                ),
            },
            user_id=user.id,
            ip_hash=_ip_hash(request, settings.secret_key.get_secret_value()),
        )
    # The reply is out; free the refs it used, unless a draft or scheduled row still
    # holds one (edit-then-reply can share a ref). Same rule as the runner and wipe_done.
    await ops._delete_orphan_refs(session, {f["ref"] for f in files}, user.id)
    await session.commit()

    return ReplyResponse(post_id=post.id, created_at=post.create_at_ms)


async def _post_refs(
    mm: MattermostClient, channel_id: str, post_id: str, post: dict
) -> tuple[dict, str]:
    """The refs a card stores for one post, plus its resolved thread root.

    Same shape as sync writes (`sync_service._mm_card_source_data`): routing
    ids only, no message and no author.
    """
    channel = await mm.get_channel(channel_id)
    team_slug = await mm.get_team_slug(channel.team_id)
    if not team_slug:
        # A DM or group channel has no team, and the web UI still routes on one.
        team_slug = await mm.get_my_first_team_slug()
    root_id = as_str(post.get("root_id")) or post_id
    return {
        "post_id": post_id,
        "channel_id": channel_id,
        "channel_name": channel.name,
        "permalink": mm.build_permalink(team_slug, post_id),
        "thread_root_id": root_id,
    }, root_id


@router.post("/from-post", status_code=201, responses=RATE_LIMITED)
@limiter.limit("30/minute")
async def promote_post_to_card(
    request: Request,
    response: Response,
    payload: PromoteRequest,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> PromoteResponse:
    """Promote an unread Mattermost message onto "Nog te doen" or the leeslijst.

    `track=todo` needs a `stage` (`doe-nu` or `backlog`); `track=reading_list`
    takes none. `bubble_up_at` is optional, task-list only, and must be in the
    future - the card hides until then and surfaces at `doe-nu` after. The
    message is saved in Mattermost as part of this, because an active card
    that is not in your saved list is auto-completed by the next sync run.

    A message that already has a card reuses that card and puts it where you
    just asked for, including when it was finished - `created` is false and
    `card.id` names it, so the UI can say the message was already somewhere.
    A revival answers 200; a fresh card answers 201.

    400 when the post is not in the named channel, 401 when the linked token no
    longer works, 404 when the account is not yours or you are not in that
    channel, 422 on an id that is not a Mattermost id, a track and stage that
    do not go together, or a `bubble_up_at` that is not in the future, 503
    while the server runs with `WAGGLE_DRY_RUN=1`.
    Rate limit: 30/minute.
    """
    refuse_dry_run(settings)
    mm = await get_mm_client_for_card(session, settings, user.id, payload.account_id)

    try:
        memberships = {m.channel_id for m in await mm.list_my_channel_memberships()}
        # Before any other lookup: a caller must not be able to name a channel
        # it is not in, and the post lookup would answer for it. 404, never 403.
        if payload.channel_id not in memberships:
            raise HTTPException(status_code=404, detail="Dit kanaal is niet gevonden.")
        post = await mm.get_post(payload.post_id)
        if as_str(post.get("channel_id")) != payload.channel_id:
            raise HTTPException(status_code=400, detail="Dit bericht hoort niet bij dit kanaal.")
        source_data, root_id = await _post_refs(mm, payload.channel_id, payload.post_id, post)
        me = await mm.verify_token()
    except MattermostTokenInvalidError as exc:
        raise HTTPException(status_code=401, detail=RECONNECT_REQUIRED_DETAIL) from exc
    except MattermostError as exc:
        raise http_from_mm_error(exc) from exc

    existing = await card_service._card_for_post(
        session, user.id, payload.account_id, payload.post_id
    )
    # Save first, then insert: a card outside the flagged set is auto-completed
    # by the very next sync run as `externally_unsaved`, so the reverse order
    # loses the promote silently.
    try:
        await mm.save_post(as_str(me.id), payload.post_id)
    except MattermostTokenInvalidError as exc:
        raise HTTPException(status_code=401, detail=RECONNECT_REQUIRED_DETAIL) from exc
    except MattermostError as exc:
        raise http_from_mm_error(exc) from exc

    try:
        card, created = await card_service.promote_post(
            session,
            user.id,
            account_id=payload.account_id,
            post_id=payload.post_id,
            source_data=source_data,
            thread_root_id=root_id,
            track=payload.track,
            stage=payload.stage,
            bubble_up_at=payload.bubble_up_at,
        )
        await session.commit()
    except BaseException:
        await session.rollback()
        # Compensate only for a save this call made: a card that was already
        # there owns its own save, and unsaving it would leave it active and
        # unsaved - the exact divergence this ordering exists to prevent.
        if existing is None:
            with contextlib.suppress(Exception):
                await mm.unsave_post(as_str(me.id), payload.post_id)
        raise

    if not created:
        response.status_code = 200
    return PromoteResponse(card=CardRead.from_card(card), created=created)
