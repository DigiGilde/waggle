"""Endpoints for drafts, scheduled posts, and outgoing-file uploads.

All mutating verbs are protected by the existing Origin-CSRF middleware.
Rate-limits via slowapi (auth.limiter), keyed per user with the IP as fallback.

Every `detail` here is Dutch: the composer and the outbox render it verbatim
(ComposeOverlay, ReplyComposer, UitgaandePost, useFileUpload), so it is UI text,
not a developer string. Routers whose errors the frontend never shows keep
English details.

Each one is a full sentence and ends in a full stop, unless it ends in an
interpolated value. Not "Kaart niet gevonden." - a label with a stop after it
is neither a sentence nor a label.
"""

import contextlib
import uuid
from typing import Annotated

import structlog
from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import Settings, get_settings
from ..integrations import MattermostClient, MattermostError, MattermostTokenInvalidError
from ..mm_errors import RECONNECT_REQUIRED_DETAIL, http_from_mm_error, refuse_dry_run
from ..models import Card, ConnectedAccount, User
from ..models.account import AccountProvider, AccountStatus
from ..models.audit_event import AuditEventType
from ..models.outgoing_post import ChannelType, OutgoingDestination, OutgoingState
from ..schemas.outgoing_post import (
    DraftList,
    DraftRead,
    DraftWrite,
    MessageSentResponse,
    NewMessageCreate,
    NewMessageDraftRead,
    NewMessageDraftWrite,
    NewMessageScheduledCreate,
    OutgoingFileUpload,
    ScheduledPostCreate,
    ScheduledPostList,
    ScheduledPostPatch,
    ScheduledPostRead,
    WipeDoneResponse,
)
from ..services import audit_service, mm_targets_service, outgoing_files
from ..services import outgoing_post_service as ops
from ..units import mb
from .auth import limiter
from .deps import (
    _ip_hash,
    db_session,
    get_mm_client_for_card,
    mm_client_for_account,
    require_terms_accepted,
    require_user,
    settings_dep,
)
from .rate_limits import RATE_LIMITED

# No default tag: this module holds four groups (drafts, scheduled posts,
# messages, attachments) and a route-level tag is added to the router's
# rather than replacing it. Every route below says which group it is in.
log = structlog.get_logger(__name__)

router = APIRouter()
# Apart from the rest because create_app gives it a request-size limit of its own.
upload_router = APIRouter()

# Also used by the app-level ENOSPC handler in main.py: a full disk can hit during
# multipart parsing, before this router's own guard runs.
DISK_FULL_DETAIL = "Er is nu te weinig opslagruimte voor deze bijlage. Probeer het later opnieuw."


def _parse_positive_int(value: object) -> int | None:
    """A usable byte count, or None. Guards a value that comes off a linked server."""
    if not isinstance(value, int | str):
        return None
    try:
        parsed = int(value)
    except ValueError:
        return None
    return parsed if parsed > 0 else None


async def _max_file_bytes_for(session: AsyncSession, user_id: uuid.UUID) -> int:
    """The biggest file we will accept for this user - never above the hard cap.

    Two numbers combine. The dynamic one is the target Mattermost server's own
    MaxFileSize, read from its client config at link time (we do not own it: an admin
    moves it, and it is exactly the pair of contradictory constants this replaces - 50
    MB in one file, 100 MB in another, because MM raised its own default in MM-31277).
    With several servers linked, take the smallest: a parked file has to fit wherever
    the user sends it.

    But that number is attacker-influenced - a user can link a public server they
    control and have it advertise 10 GB - so it may only ever LOWER the cap. The
    operator-owned absolute_max_upload_bytes is the ceiling that actually bounds the
    request buffer.
    """
    rows = (
        (
            await session.execute(
                select(ConnectedAccount.meta).where(
                    ConnectedAccount.user_id == user_id,
                    ConnectedAccount.provider == AccountProvider.MATTERMOST,
                )
            )
        )
        .scalars()
        .all()
    )
    hard_cap = get_settings().absolute_max_upload_bytes
    limits = [
        parsed
        for meta in rows
        if isinstance(meta, dict)
        and (parsed := _parse_positive_int(meta.get("mm_max_file_size"))) is not None
    ]
    dynamic = min(limits) if limits else outgoing_files.DEFAULT_MAX_FILE_BYTES
    return min(dynamic, hard_cap)


def _serialize_draft(op) -> DraftRead:
    return DraftRead(
        id=op.id,
        card_id=op.card_id,
        content=op.content,
        files=ops.to_files_schema(op),
        updated_at=op.updated_at,
        channel_type=op.channel_type,
        channel_display_name=op.channel_display_name,
        team_display_name=op.team_display_name,
        dm_display_name=op.dm_display_name,
        account_id=op.account_id,
        channel_id=op.channel_id,
        root_id=op.root_id,
    )


def _serialize_scheduled(op) -> ScheduledPostRead:
    return ScheduledPostRead(
        id=op.id,
        card_id=op.card_id,
        account_id=op.account_id,
        channel_id=op.channel_id,
        channel_type=op.channel_type,
        channel_display_name=op.channel_display_name,
        team_display_name=op.team_display_name,
        destination=op.destination,
        root_id=op.root_id,
        state=op.state,
        content=op.content,
        scheduled_at=op.scheduled_at,
        editing_until=op.editing_until,
        sequence=op.sequence,
        abort_on_thread_change=op.abort_on_thread_change,
        mark_card_done_on_send=op.mark_card_done_on_send,
        cancellation_reason=op.cancellation_reason,
        cancellation_detail=op.cancellation_detail,
        files=ops.to_files_schema(op),
        sent_post_id=op.sent_post_id,
        sending_attempts=op.sending_attempts,
        last_error=op.last_error,
        last_attempt_at=op.last_attempt_at,
        created_at=op.created_at,
        updated_at=op.updated_at,
    )


async def _ensure_card(session: AsyncSession, user_id: uuid.UUID, card_id: uuid.UUID) -> Card:
    from sqlalchemy import select as _select

    card = (
        await session.execute(_select(Card).where(Card.id == card_id, Card.user_id == user_id))
    ).scalar_one_or_none()
    if card is None:
        raise HTTPException(status_code=404, detail="Deze kaart is niet gevonden.")
    return card


# ---------- Drafts ----------------------------------------------------------


@router.get("/cards/{card_id}/draft", tags=["drafts"])
async def get_draft(
    card_id: uuid.UUID,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> DraftRead | None:
    """Return the user's draft for this card, or null if none exists.

    Returns 200 + null when the card exists and the user owns it but has no
    draft yet - this is a legitimate state, not an error. 404 is reserved for
    "card not found" (which `_ensure_card` raises, and also covers "card
    belongs to a different user" so we don't leak existence).
    """
    await _ensure_card(session, user.id, card_id)
    op = await ops.get_draft(session, user.id, card_id)
    if op is None:
        return None
    return _serialize_draft(op)


@router.put("/cards/{card_id}/draft", tags=["drafts"], responses=RATE_LIMITED)
@limiter.limit("60/minute")
async def put_draft(
    request: Request,
    card_id: uuid.UUID,
    body: DraftWrite,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> DraftRead:
    """Save the reply you are typing on a card. Creates or replaces it.

    One draft per card, so this is an upsert: send the whole body every time.
    `file_refs` are refs from `POST /api/outgoing-files`, and a ref that is not
    yours or no longer exists is 400. Nothing here reaches Mattermost - send it
    with `POST /api/cards/{card_id}/reply` or queue it with
    `POST /api/cards/{card_id}/scheduled-posts`.

    404 when the card is not yours. Rate limit: 60/minute.
    """
    await _ensure_card(session, user.id, card_id)
    try:
        op = await ops.upsert_draft(session, user.id, card_id, body.content, body.file_refs)
    except ops.FileRefMissingError as exc:
        raise HTTPException(
            status_code=400, detail=f"Deze bijlage is niet gevonden: {exc}"
        ) from exc
    await session.commit()
    await session.refresh(op)
    return _serialize_draft(op)


@router.delete("/cards/{card_id}/draft", status_code=204, tags=["drafts"])
async def delete_draft(
    card_id: uuid.UUID,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> None:
    """Throw away this card's draft. 204, no body.

    Idempotent: 204 whether or not there was a draft. Files the draft was
    holding are released with it, unless a scheduled post still refers to them.
    404 when the card is not yours.
    """
    await _ensure_card(session, user.id, card_id)
    await ops.delete_draft(session, user.id, card_id)
    await session.commit()


@router.get("/drafts", tags=["drafts"])
async def list_drafts(
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> DraftList:
    """Every draft the caller owns. Drafts appear in no other list: both
    scheduled-post endpoints filter state='draft' out."""
    rows = await ops.list_drafts(session, user.id)
    return DraftList(items=[_serialize_draft(op) for op in rows])


# ---------- Scheduled posts -------------------------------------------------


@router.post(
    "/cards/{card_id}/scheduled-posts",
    status_code=201,
    tags=["scheduled-posts"],
    responses=RATE_LIMITED,
)
@limiter.limit("120/hour")
async def create_scheduled_post(
    request: Request,
    card_id: uuid.UUID,
    body: ScheduledPostCreate,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> ScheduledPostRead:
    """Queue a reply in this card's thread for later.

    `scheduled_at` has to be in the future. Either `content` or one file ref is
    required; `sequence` orders several posts queued for the same moment.
    `mark_card_done_on_send` completes the card once it goes out. With
    `abort_on_thread_change` the conversation is snapshotted now and the send is
    abandoned if it moved on in the meantime: a change in the thread, or any new
    message when the card is in a direct or group message. Best effort: a
    snapshot that fails leaves the post scheduled without that guard. A post
    with `destination=channel` in an ordinary channel has nothing to watch.

    Nothing is sent here. A background runner picks the row up at its time;
    watch its `state` (`pending`, `sent`, `failed`, `cancelled`).

    400 on a time in the past, an empty message or a ref that is not yours;
    404 when the card is not yours; 409 with `destination=channel` on a card
    whose channel is unknown. Rate limit: 120/hour.
    """
    if not body.content.strip() and not body.file_refs:
        raise HTTPException(
            status_code=400, detail="Geef een tekst op of voeg ten minste één bijlage toe."
        )
    card = await _ensure_card(session, user.id, card_id)

    # The runner resolves the channel from the card at fire time. Checking it now
    # turns a failure days later into a 409 the composer can still act on.
    if body.destination is OutgoingDestination.CHANNEL and not (card.source_data or {}).get(
        "channel_id"
    ):
        raise HTTPException(
            status_code=409, detail="Deze kaart heeft geen kanaal; antwoorden kan niet."
        )

    # Without a baseline abort_on_thread_change is a no-op: the runner has nothing
    # to compare to and sends.
    thread_baseline = None
    if body.abort_on_thread_change:
        mm = await _maybe_build_mm_client(session, user.id, card.account_id)
        if mm is not None:
            thread_baseline = await _snapshot_card_baseline(mm, card, body.destination)

    try:
        op = await ops.create_scheduled(
            session,
            user.id,
            card_id,
            content=body.content,
            scheduled_at=body.scheduled_at,
            abort_on_thread_change=body.abort_on_thread_change,
            mark_card_done_on_send=body.mark_card_done_on_send,
            file_refs=body.file_refs,
            sequence=body.sequence,
            idempotency_key=body.idempotency_key,
            thread_baseline=thread_baseline,
            destination=body.destination,
        )
    except ops.ScheduledAtInPastError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ops.FileRefMissingError as exc:
        raise HTTPException(
            status_code=400, detail=f"Deze bijlage is niet gevonden: {exc}"
        ) from exc
    await session.commit()
    await session.refresh(op)
    return _serialize_scheduled(op)


# ---------- New-message composer (new-message) --------------------------------


def _serialize_new_message_draft(op) -> NewMessageDraftRead:
    return NewMessageDraftRead(
        id=op.id,
        content=op.content,
        files=ops.to_files_schema(op),
        account_id=op.account_id,
        channel_id=op.channel_id,
        channel_type=op.channel_type,
        channel_display_name=op.channel_display_name,
        team_display_name=op.team_display_name,
        dm_user_id=op.dm_user_id,
        dm_display_name=op.dm_display_name,
        updated_at=op.updated_at,
    )


def _one_target(channel_id: str | None, dm_user_id: str | None) -> None:
    if bool(channel_id) == bool(dm_user_id):
        raise HTTPException(
            status_code=400, detail="Geef precies één van channel_id of dm_user_id op."
        )


def _non_empty(content: str, file_refs: list[str]) -> None:
    if not content.strip() and not file_refs:
        raise HTTPException(
            status_code=400, detail="Geef een tekst op of voeg ten minste één bijlage toe."
        )


async def _verify_account_owned(
    session: AsyncSession, user_id: uuid.UUID, account_id: uuid.UUID | None
) -> None:
    """A new-message draft may carry an account_id (chosen server). It is a route
    reference (FK), so validate ownership here even though the target-in-channel
    validation only runs at submit."""
    if account_id is None:
        return
    owned = (
        await session.execute(
            select(ConnectedAccount.id).where(
                ConnectedAccount.id == account_id, ConnectedAccount.user_id == user_id
            )
        )
    ).scalar_one_or_none()
    if owned is None:
        raise HTTPException(status_code=400, detail="Dit account is niet gevonden.")


async def _resolve_target_or_http(
    client: MattermostClient,
    user_id: uuid.UUID,
    account_id: uuid.UUID,
    *,
    channel_id: str | None,
    dm_user_id: str | None,
    dry_run: bool = False,
) -> mm_targets_service.ResolvedTarget:
    try:
        return await mm_targets_service.resolve_target(
            client,
            user_id,
            account_id,
            channel_id=channel_id,
            dm_user_id=dm_user_id,
            dry_run=dry_run,
        )
    except mm_targets_service.TargetValidationError as exc:
        raise HTTPException(status_code=400, detail=exc.detail) from exc
    except MattermostTokenInvalidError as exc:
        raise HTTPException(status_code=401, detail=RECONNECT_REQUIRED_DETAIL) from exc
    except MattermostError as exc:
        raise http_from_mm_error(exc) from exc


@router.get("/new-message-draft/{draft_id}", tags=["drafts"])
async def get_new_message_draft(
    draft_id: uuid.UUID,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> NewMessageDraftRead:
    """A specific new-message draft. 404 if it no longer exists (deleted or sent)."""
    op = await ops.get_new_message_draft_by_id(session, user.id, draft_id)
    if op is None:
        raise HTTPException(status_code=404, detail="Dit concept is niet gevonden.")
    return _serialize_new_message_draft(op)


@router.post(
    "/new-message-draft",
    status_code=201,
    tags=["drafts"],
    responses=RATE_LIMITED,
)
@limiter.limit("60/minute")
async def create_new_message_draft(
    request: Request,
    body: NewMessageDraftWrite,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> NewMessageDraftRead:
    """Start a standalone draft: a message with no card behind it.

    Everything is optional at this point, because the composer saves as you
    type. A target may be named already - `account_id` plus either `channel_id`
    or `dm_user_id`, with the display names to show alongside them - but it is
    only validated when you actually send or schedule the message.

    Answers 201 with the draft, including the id the update and delete routes
    need. 400 for an `account_id` that is not yours or a ref that does not
    exist. Rate limit: 60/minute.
    """
    await _verify_account_owned(session, user.id, body.account_id)
    try:
        op = await ops.create_new_message_draft(
            session,
            user.id,
            content=body.content,
            file_refs=body.file_refs,
            account_id=body.account_id,
            channel_id=body.channel_id,
            channel_type=body.channel_type,
            channel_display_name=body.channel_display_name,
            team_display_name=body.team_display_name,
            dm_user_id=body.dm_user_id,
            dm_display_name=body.dm_display_name,
        )
    except ops.FileRefMissingError as exc:
        raise HTTPException(
            status_code=400, detail=f"Deze bijlage is niet gevonden: {exc}"
        ) from exc
    await session.commit()
    return _serialize_new_message_draft(op)


@router.put(
    "/new-message-draft/{draft_id}",
    tags=["drafts"],
    responses=RATE_LIMITED,
)
@limiter.limit("60/minute")
async def update_new_message_draft(
    request: Request,
    draft_id: uuid.UUID,
    body: NewMessageDraftWrite,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> NewMessageDraftRead:
    """Replace a standalone draft. Send the whole body, not a patch.

    This is what the composer calls while you type, so expect to call it often;
    fields left out are cleared, not kept. 404 when the draft is gone (deleted,
    sent or scheduled), 400 for an `account_id` that is not yours or a ref that
    does not exist. Rate limit: 60/minute.
    """
    await _verify_account_owned(session, user.id, body.account_id)
    try:
        op = await ops.update_new_message_draft(
            session,
            user.id,
            draft_id,
            content=body.content,
            file_refs=body.file_refs,
            account_id=body.account_id,
            channel_id=body.channel_id,
            channel_type=body.channel_type,
            channel_display_name=body.channel_display_name,
            team_display_name=body.team_display_name,
            dm_user_id=body.dm_user_id,
            dm_display_name=body.dm_display_name,
        )
    except ops.FileRefMissingError as exc:
        raise HTTPException(
            status_code=400, detail=f"Deze bijlage is niet gevonden: {exc}"
        ) from exc
    if op is None:
        raise HTTPException(status_code=404, detail="Dit concept is niet gevonden.")
    await session.commit()
    return _serialize_new_message_draft(op)


@router.delete("/new-message-draft/{draft_id}", status_code=204, tags=["drafts"])
async def delete_new_message_draft(
    draft_id: uuid.UUID,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> None:
    """Throw away a standalone draft. 204, no body.

    Idempotent: 204 for an id that is already gone or was never yours. Sending
    or scheduling the draft consumes it, so a client that does either does not
    need to call this.
    """
    await ops.delete_new_message_draft_by_id(session, user.id, draft_id)
    await session.commit()


async def _validate_and_resolve(
    body: NewMessageScheduledCreate | NewMessageCreate,
    user: User,
    session: AsyncSession,
    settings: Settings,
) -> tuple[MattermostClient, mm_targets_service.ResolvedTarget]:
    """Shared preamble for both new-message send endpoints: exactly-one-of target,
    non-empty content-or-files, resolve the account's owner-checked MM client, and
    validate/resolve the target (a channel must be yours; a DM person is resolved
    to a real channel_id). Kept in one place so the validation never drifts between
    scheduling and direct-send."""
    # Normalize "" to None so an empty channel_id next to a valid dm_user_id (or
    # vice versa) routes to the intended branch instead of failing on the empty one.
    channel_id = body.channel_id or None
    dm_user_id = body.dm_user_id or None
    _one_target(channel_id, dm_user_id)
    _non_empty(body.content, body.file_refs)
    client = await get_mm_client_for_card(session, settings, user.id, body.account_id)
    target = await _resolve_target_or_http(
        client,
        user.id,
        body.account_id,
        channel_id=channel_id,
        dm_user_id=dm_user_id,
        dry_run=settings.dry_run,
    )
    return client, target


@router.post(
    "/scheduled-posts",
    status_code=201,
    tags=["scheduled-posts"],
    responses=RATE_LIMITED,
)
@limiter.limit("120/hour")
async def create_new_message_scheduled_post(
    request: Request,
    body: NewMessageScheduledCreate,
    user: Annotated[User, Depends(require_terms_accepted)],
    session: Annotated[AsyncSession, Depends(db_session)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> ScheduledPostRead:
    """Queue a standalone message - one with no card behind it - for later.

    Name exactly one target: `channel_id` or `dm_user_id`, both against
    `account_id`. The target is resolved and checked against Mattermost now, so
    a channel you cannot post in fails here rather than at send time; a person
    is turned into a real conversation id. `scheduled_at` has to be in the
    future, and either `content` or one file ref is required.

    With `abort_on_thread_change` a direct or group message is held when someone
    wrote in that conversation in the meantime. Best effort, and without effect
    for a channel.

    Deleting the draft this came from is the client's job.

    400 on a bad target, an empty message, a time in the past or a ref that is
    not yours; 401 when the linked token no longer works; 403 until the terms
    are accepted; 502 when Mattermost cannot be reached. Rate limit: 120/hour.
    """
    client, target = await _validate_and_resolve(body, user, session, settings)
    thread_baseline = None
    if body.abort_on_thread_change:
        thread_baseline = await snapshot_baseline(
            client,
            root_id=None,
            channel_id=target.channel_id,
            channel_type=target.channel_type,
        )
    try:
        op = await ops.create_scheduled_new_message(
            session,
            user.id,
            account_id=target.account_id,
            channel_id=target.channel_id,
            channel_type=target.channel_type,
            channel_display_name=target.channel_display_name,
            team_display_name=target.team_display_name,
            content=body.content,
            scheduled_at=body.scheduled_at,
            file_refs=body.file_refs,
            sequence=body.sequence,
            idempotency_key=body.idempotency_key,
            abort_on_thread_change=body.abort_on_thread_change,
            thread_baseline=thread_baseline,
        )
    except ops.ScheduledAtInPastError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ops.FileRefMissingError as exc:
        raise HTTPException(
            status_code=400, detail=f"Deze bijlage is niet gevonden: {exc}"
        ) from exc
    # The composer deletes the source draft (by id) once the schedule succeeds.
    await session.commit()
    return _serialize_scheduled(op)


@router.post("/messages", status_code=201, tags=["messages"], responses=RATE_LIMITED)
@limiter.limit("30/minute")
async def create_message(
    request: Request,
    body: NewMessageCreate,
    user: Annotated[User, Depends(require_terms_accepted)],
    session: Annotated[AsyncSession, Depends(db_session)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> MessageSentResponse:
    """Send a message to a channel or a person, right now.

    The standalone counterpart of a reply: no card, no thread. Name exactly one
    target, `channel_id` or `dm_user_id`, both against `account_id`; a person is
    resolved to a real conversation, creating it if this is the first message.
    `file_refs` come from `POST /api/outgoing-files` and are uploaded as part of
    the send. `pending_post_id` is handed to Mattermost as its dedupe key, so a
    retry inside its window does not post twice.

    Answers the new post's id and the channel it landed in.

    400 on a bad target, an empty message or a ref that is not yours; 401 when
    the linked token no longer works; 403 until the terms are accepted; 413 and
    the other Mattermost refusals come back as themselves; 502 for anything
    else upstream; 503 while the server runs with `WAGGLE_DRY_RUN=1`.
    Rate limit: 30/minute.
    """
    refuse_dry_run(settings)
    client, target = await _validate_and_resolve(body, user, session, settings)
    try:
        files = ops._file_entries_from_refs(body.file_refs, user.id)
    except ops.FileRefMissingError as exc:
        raise HTTPException(
            status_code=400, detail=f"Deze bijlage is niet gevonden: {exc}"
        ) from exc
    try:
        file_ids = await ops.upload_files_to_mm(client, target.channel_id, files, user.id)
        post = await client.create_post(
            channel_id=target.channel_id,
            message=body.content,
            file_ids=file_ids,
            pending_post_id=body.pending_post_id,
        )
    except MattermostTokenInvalidError as exc:
        raise HTTPException(status_code=401, detail=RECONNECT_REQUIRED_DETAIL) from exc
    except ops.FileMissingOnDiskError as exc:
        raise HTTPException(
            status_code=400, detail=f"Deze bijlage staat niet meer op de server: {exc}"
        ) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except MattermostError as exc:
        raise http_from_mm_error(exc) from exc
    if files:
        await audit_service.emit_event(
            session,
            AuditEventType.OUTGOING_ATTACHMENT_SENT,
            {"count": len(files), "channel_id": target.channel_id, "mode": "message"},
            user_id=user.id,
            ip_hash=_ip_hash(request, settings.secret_key.get_secret_value()),
        )
    await ops._delete_orphan_refs(session, {f["ref"] for f in files}, user.id)
    await session.commit()
    return MessageSentResponse(post_id=post.id, channel_id=target.channel_id)


async def _maybe_build_mm_client(
    session: AsyncSession, user_id: uuid.UUID, account_id: uuid.UUID | None
) -> MattermostClient | None:
    """Build an MM client for the card's server, or None if not usable.

    Non-fatal by design: scheduling and editing work even without a usable MM
    account (abort-on-change is best-effort)."""
    if not account_id:
        return None
    q = select(ConnectedAccount).where(
        ConnectedAccount.id == account_id,
        ConnectedAccount.user_id == user_id,
    )
    account = (await session.execute(q)).scalar_one_or_none()
    if account is None or account.status != AccountStatus.OK:
        return None
    try:
        return mm_client_for_account(account, get_settings())
    except Exception as exc:  # noqa: BLE001 - see docstring
        log.warning("snapshot_client_unavailable", error=type(exc).__name__)
        return None


async def _snapshot_card_baseline(
    mm: MattermostClient, card: Card, destination: OutgoingDestination
) -> dict | None:
    """`snapshot_baseline` for a card, which knows its channel but not the type."""
    sd = card.source_data or {}
    channel_id = sd.get("channel_id")
    channel_type = None
    if channel_id:
        try:
            channel_type = (await mm.get_channel(channel_id)).type
        except Exception as exc:  # noqa: BLE001 - best effort, the thread can still be watched
            log.warning("schedule_channel_type_unknown", error=type(exc).__name__)
    root_id = None
    if destination is OutgoingDestination.THREAD:
        root_id = card.thread_root_id or sd.get("thread_root_id") or card.source_id
    return await snapshot_baseline(
        mm, root_id=root_id, channel_id=channel_id, channel_type=channel_type
    )


async def _baseline_after_edit(
    session: AsyncSession, user_id: uuid.UUID, op_id: uuid.UUID, body: ScheduledPostPatch
) -> dict | None:
    """The conversation as it stands now, for a post the user just edited with
    that in view. None when there is nothing to watch or to read: the post then
    keeps the baseline it had."""
    op = await ops.get_scheduled(session, user_id, op_id)
    guarded = op and (
        op.abort_on_thread_change
        if body.abort_on_thread_change is None
        else body.abort_on_thread_change
    )
    if op is None or not guarded or op.state != OutgoingState.SCHEDULED:
        return None
    mm = await _maybe_build_mm_client(session, user_id, op.account_id)
    if mm is None:
        return None
    card = await session.get(Card, op.card_id) if op.card_id else None
    if card is not None:
        fresh = await _snapshot_card_baseline(mm, card, op.destination)
    else:
        fresh = await snapshot_baseline(
            mm, root_id=op.root_id, channel_id=op.channel_id, channel_type=op.channel_type
        )
    # A part that could not be read now keeps its old value.
    return {**(op.thread_baseline or {}), **fresh} if fresh else None


async def snapshot_baseline(
    mm: MattermostClient,
    *,
    root_id: str | None,
    channel_id: str | None,
    channel_type: str | None,
) -> dict | None:
    """What the runner compares the live conversation to before it sends.

    A thread reply watches its thread (`snapshot_thread`). In a direct or group
    message people also answer outside the thread, so there every new message
    counts: `conversation` holds the channel and the time of its newest post, by
    Mattermost's clock. A message of its own in an ordinary channel watches
    nothing: unrelated posts there would hold nearly every one.

    Never raises: a part that cannot be read is left out, because losing the
    guard beats losing the scheduled message. None when nothing is left.
    """
    baseline: dict = {}
    if root_id:
        try:
            baseline.update(await snapshot_thread(mm, root_id) or {})
        except Exception as exc:  # noqa: BLE001 - see docstring
            log.warning("schedule_thread_snapshot_failed", error=type(exc).__name__)
    if channel_id and channel_type in (ChannelType.DIRECT, ChannelType.GROUP):
        try:
            page = await mm.get_channel_posts(channel_id, per_page=1, collapsed_threads=False)
            newest = max((int(p.get("create_at") or 0) for p in page["posts"].values()), default=0)
            baseline["conversation"] = {"channel_id": channel_id, "since_ms": newest}
        except Exception as exc:  # noqa: BLE001 - see docstring
            log.warning("schedule_conversation_snapshot_failed", error=type(exc).__name__)
    return baseline or None


async def snapshot_thread(mm: MattermostClient, root_id: str) -> dict | None:
    """Snapshot a thread's root and its replies.

    The runner (`scheduled_runner._detect_thread_change`) compares this
    snapshot to the live thread on tick-time. Shape:
      {
        "root_post_id": str,
        "root_update_at_ms": int,
        "root_edit_at_ms": int,
        "reply_ids": list[str],            # in MM's reported order
        "reply_update_at_ms": list[int],   # parallel to reply_ids
        "reply_edit_at_ms": list[int],     # parallel to reply_ids
      }

    The runner goes by edit_at, which only moves when the text is edited;
    update_at moves on any change. It stays for rows scheduled before edit_at
    was stored, and for an older runner during a rollout.
    """
    thread = await mm.get_thread(root_id)
    posts = thread.get("posts") or {}
    order = thread.get("order") or list(posts.keys())
    root = posts.get(root_id) or {}
    if not root:
        return None
    reply_ids = [
        pid for pid in order if pid != root_id and (posts.get(pid) or {}).get("root_id") == root_id
    ]
    return {
        "root_post_id": root_id,
        "root_update_at_ms": int(root.get("update_at") or 0),
        "root_edit_at_ms": int(root.get("edit_at") or 0),
        "reply_ids": reply_ids,
        "reply_update_at_ms": [int(posts[pid].get("update_at") or 0) for pid in reply_ids],
        "reply_edit_at_ms": [int(posts[pid].get("edit_at") or 0) for pid in reply_ids],
    }


@router.get("/scheduled-posts", tags=["scheduled-posts"])
async def list_scheduled_posts(
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
    state: Annotated[
        str | None, Query(pattern=r"^(pending|cancelled|failed|sent|everything|all)$")
    ] = None,
) -> ScheduledPostList:
    """The outbox: scheduled posts and what became of them.

    Without `state`, or with `all`, you get everything still in flight or gone
    wrong - queued, sending, cancelled and failed - but not what went out.
    `state` otherwise picks one of `pending`, `sent`, `failed` or `cancelled`,
    and `everything` gets the lot, sent included.

    Drafts are never in here; they are under **drafts**.
    """
    rows = await ops.list_all_scheduled(session, user.id, state_filter=state)
    return ScheduledPostList(items=[_serialize_scheduled(r) for r in rows])


@router.get("/cards/{card_id}/scheduled-posts", tags=["scheduled-posts"])
async def list_scheduled_for_card(
    card_id: uuid.UUID,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
    include_terminal: Annotated[bool, Query()] = False,
) -> ScheduledPostList:
    """The scheduled posts belonging to one card.

    Pending ones only, unless `include_terminal=true` adds the sent, failed and
    cancelled rows. 404 when the card is not yours.
    """
    await _ensure_card(session, user.id, card_id)
    rows = await ops.list_scheduled_for_card(
        session, user.id, card_id, include_terminal=include_terminal
    )
    return ScheduledPostList(items=[_serialize_scheduled(r) for r in rows])


@router.delete("/scheduled-posts/{op_id}", status_code=204, tags=["scheduled-posts"])
async def cancel_scheduled_post(
    op_id: uuid.UUID,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> None:
    """Cancel a queued post. 204, no body.

    Only while it is still waiting: once the runner has locked the row to send
    it, this is 410 and the post goes out anyway. 404 when the post is not
    yours or never existed.
    """
    try:
        await ops.cancel_scheduled(session, user.id, op_id)
    except ops.ScheduledPostNotFoundError as exc:
        raise HTTPException(
            status_code=404, detail="Dit geplande bericht is niet gevonden."
        ) from exc
    except ops.ScheduledPostLockedError as exc:
        raise HTTPException(
            status_code=410, detail="Te laat: dit bericht wordt nu verzonden."
        ) from exc
    await session.commit()


@router.patch("/scheduled-posts/{op_id}", tags=["scheduled-posts"], responses=RATE_LIMITED)
@limiter.limit("60/minute")
async def patch_scheduled_post(
    request: Request,
    op_id: uuid.UUID,
    body: ScheduledPostPatch,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> ScheduledPostRead:
    """Change a queued post: its text, its time, its files, its order.

    Fields left out keep their value. A new `scheduled_at` still has to be in
    the future. Same window as cancelling: 410 once the runner has taken the
    row, whether it is sending or already sent. With `abort_on_thread_change`,
    only what changes in the conversation after this edit holds the post back.
    Rate limit: 60/minute.

    400 on a time in the past or a ref that is not yours, 404 when the post is
    not yours.
    """
    thread_baseline = None
    if body.model_fields_set - {"sequence"}:
        thread_baseline = await _baseline_after_edit(session, user.id, op_id, body)
    try:
        op = await ops.patch_scheduled(
            session,
            user.id,
            op_id,
            content=body.content,
            scheduled_at=body.scheduled_at,
            sequence=body.sequence,
            file_refs=body.file_refs,
            abort_on_thread_change=body.abort_on_thread_change,
            thread_baseline=thread_baseline,
        )
    except ops.ScheduledPostNotFoundError as exc:
        raise HTTPException(
            status_code=404, detail="Dit geplande bericht is niet gevonden."
        ) from exc
    except ops.ScheduledPostLockedError as exc:
        raise HTTPException(
            status_code=410,
            detail="Te laat: dit bericht is al verzonden of wordt nu verzonden.",
        ) from exc
    except ops.ScheduledAtInPastError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ops.FileRefMissingError as exc:
        raise HTTPException(
            status_code=400, detail=f"Deze bijlage is niet gevonden: {exc}"
        ) from exc
    await session.commit()
    await session.refresh(op)
    return _serialize_scheduled(op)


@router.post("/scheduled-posts/{op_id}/send-now", tags=["scheduled-posts"])
async def send_scheduled_now(
    op_id: uuid.UUID,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> ScheduledPostRead:
    """Stop waiting and send this queued post at the next tick.

    Moves `scheduled_at` to now and drops the `abort_on_thread_change` guard.
    The background runner does the sending, so the response says `pending`, not
    `sent`. Poll the row to see where it ended up.
    410 when the runner already has it, 404 when the post is not yours.
    """
    try:
        op = await ops.schedule_now(session, user.id, op_id)
    except ops.ScheduledPostNotFoundError as exc:
        raise HTTPException(
            status_code=404, detail="Dit geplande bericht is niet gevonden."
        ) from exc
    except ops.ScheduledPostLockedError as exc:
        raise HTTPException(
            status_code=410, detail="Te laat: dit bericht wordt nu verzonden."
        ) from exc
    await session.commit()
    await session.refresh(op)
    return _serialize_scheduled(op)


@router.post("/scheduled-posts/{op_id}/edit-hold", status_code=204, tags=["scheduled-posts"])
async def hold_scheduled_for_edit(
    op_id: uuid.UUID,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> None:
    """Keep a queued post from being sent while it is being edited. 204, no body.

    The hold lasts two minutes; call again to renew it, DELETE to end it. A post
    whose time passes meanwhile goes out at the first tick after the hold ends.
    410 once the post is being sent or is done, 404 when it is not yours.
    """
    try:
        await ops.hold_for_edit(session, user.id, op_id)
    except ops.ScheduledPostNotFoundError as exc:
        raise HTTPException(
            status_code=404, detail="Dit geplande bericht is niet gevonden."
        ) from exc
    except ops.ScheduledPostLockedError as exc:
        raise HTTPException(
            status_code=410,
            detail="Te laat: dit bericht is al verzonden of wordt nu verzonden.",
        ) from exc
    await session.commit()


@router.delete("/scheduled-posts/{op_id}/edit-hold", status_code=204, tags=["scheduled-posts"])
async def release_scheduled_edit_hold(
    op_id: uuid.UUID,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> None:
    """End an edit hold. 204, no body, also when there was none; 404 when not yours."""
    try:
        await ops.release_edit_hold(session, user.id, op_id)
    except ops.ScheduledPostNotFoundError as exc:
        raise HTTPException(
            status_code=404, detail="Dit geplande bericht is niet gevonden."
        ) from exc
    await session.commit()


@router.post("/scheduled-posts/{op_id}/retry", tags=["scheduled-posts"])
async def retry_scheduled_post(
    op_id: uuid.UUID,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> ScheduledPostRead:
    """Send a failed or cancelled post again, unchanged, at the next tick.

    The row itself goes back in the queue, so it drops out of the problems and
    keeps its attachments. Its thread-change guard is switched off. Like
    send-now, the answer says `pending`; poll the row for the outcome. A post
    still waiting comes back unchanged. 410 when it was sent or is being sent,
    409 when it has no channel left to go to (an imported new message without a
    server), 404 when it is not yours.
    """
    try:
        op = await ops.retry_now(session, user.id, op_id)
    except ops.ScheduledPostNotFoundError as exc:
        raise HTTPException(
            status_code=404, detail="Dit geplande bericht is niet gevonden."
        ) from exc
    except ops.ScheduledPostLockedError as exc:
        raise HTTPException(
            status_code=410, detail="Dit bericht is al verzonden of wordt nu verzonden."
        ) from exc
    except ops.ScheduledPostUnroutableError as exc:
        raise HTTPException(
            status_code=409,
            detail="Dit bericht heeft geen bestemming. Zet het terug naar concept en kies er een.",
        ) from exc
    await session.commit()
    await session.refresh(op)
    return _serialize_scheduled(op)


@router.post("/scheduled-posts/{op_id}/dismiss", status_code=204, tags=["scheduled-posts"])
async def dismiss_scheduled_post(
    op_id: uuid.UUID,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> None:
    """Clear one sent, failed or cancelled post out of the outbox. 204, no body.

    The one-row version of wipe-done, for a stopped message the user has taken
    back as a draft. Files a draft or queued post still holds stay. 409 for a
    post still waiting or being sent, 404 when it is not yours.
    """
    try:
        await ops.dismiss(session, user.id, op_id)
    except ops.ScheduledPostNotFoundError as exc:
        raise HTTPException(
            status_code=404, detail="Dit geplande bericht is niet gevonden."
        ) from exc
    except ops.ScheduledPostLockedError as exc:
        raise HTTPException(status_code=409, detail="Dit bericht wacht nog op verzending.") from exc
    await session.commit()


@router.post("/scheduled-posts/wipe-done", tags=["scheduled-posts"])
async def wipe_done(
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> WipeDoneResponse:
    """Clear the finished rows out of the outbox.

    Deletes every sent, failed and cancelled post this account has, and
    releases the files none of them still needs - a file also hanging on a
    draft or a queued post stays. Pending posts and drafts are left alone.
    Answers how many rows went.
    """
    deleted = await ops.wipe_done(session, user.id)
    await session.commit()
    return WipeDoneResponse(deleted=deleted)


# ---------- Outgoing-file uploads -------------------------------------------


@upload_router.post(
    "/outgoing-files",
    status_code=201,
    tags=["attachments"],
    responses=RATE_LIMITED,
)
@limiter.limit("30/minute")
async def upload_outgoing_file(
    request: Request,
    file: Annotated[UploadFile, File(...)],
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> OutgoingFileUpload:
    """Park an attachment on local disk and hand back a ref.

    No card in the path. A parked ref records no relationship to a card - the card_id
    on the old route did nothing but an ownership check, which require_user already
    does. This is the one upload route: the reply path used to push straight to
    Mattermost and hand back an MM file_id, which is a different currency and the
    reason attachments could not be scheduled.

    Rate limit: 30/minute.
    """
    max_bytes = await _max_file_bytes_for(session, user.id)
    settings = get_settings()

    # Reject oversized uploads at the boundary (header first, then size) so an honest
    # client is turned away before we read anything.
    too_large = HTTPException(
        status_code=413, detail=f"Dit bestand is groter dan {mb(max_bytes)} MB."
    )
    cl_header = request.headers.get("content-length")
    if cl_header is not None:
        with contextlib.suppress(ValueError):
            if int(cl_header) > max_bytes:
                raise too_large
    if file.size is not None and file.size > max_bytes:
        raise too_large

    # Read at most one byte past the cap. A lied-about Content-Length cannot force a
    # buffer larger than that, which is the whole point of the operator hard cap above:
    # without it, max_bytes could be a linked server's advertised 10 GB.
    content = await file.read(max_bytes + 1)
    if len(content) > max_bytes:
        raise too_large

    try:
        stored = outgoing_files.store_upload(
            user_id=user.id,
            filename=file.filename or "upload.bin",
            content=content,
            mime=file.content_type or "application/octet-stream",
            max_file_bytes=max_bytes,
            quota_bytes=settings.max_parked_bytes_per_user,
        )
    except outgoing_files.FileTooLargeError as exc:
        raise too_large from exc
    except outgoing_files.QuotaExceededError as exc:
        await audit_service.emit_event(
            session,
            AuditEventType.OUTGOING_ATTACHMENT_QUOTA,
            {"quota_bytes": settings.max_parked_bytes_per_user},
            user_id=user.id,
            ip_hash=_ip_hash(request, settings.secret_key.get_secret_value()),
        )
        await session.commit()
        raise HTTPException(
            status_code=413,
            detail=(
                "Je hebt te veel bijlagen geparkeerd. Verwijder er een, of verstuur je"
                " geplande berichten."
            ),
        ) from exc
    except outgoing_files.DiskFullError as exc:
        # Never the free-byte count from str(exc): that is a server number, and the
        # client has no business knowing it.
        raise HTTPException(
            status_code=status.HTTP_507_INSUFFICIENT_STORAGE,
            detail=DISK_FULL_DETAIL,
        ) from exc
    return OutgoingFileUpload(ref=stored.ref, name=stored.name, mime=stored.mime, size=stored.size)


@upload_router.delete("/outgoing-files/{ref}", status_code=204, tags=["attachments"])
async def delete_outgoing_file(
    ref: str,
    user: Annotated[User, Depends(require_user)],
) -> None:
    """Delete a not-yet-attached upload. Idempotent: 204 even if the ref is gone.

    Someone else's ref is a no-op, not an error: a ref is a bare uuid, so without the
    ownership check in delete_ref this endpoint would be a destructive IDOR.

    We don't check whether the ref is referenced by a row - that would force the client
    to coordinate composer state with deletes. Attached refs are protected because the
    row's `files` JSON keeps them; deleting the bytes under one makes the tick-loop fail
    that row with a clear error.
    """
    try:
        outgoing_files.delete_ref(ref, user.id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
