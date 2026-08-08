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

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import Settings, get_settings
from ..crypto import decrypt_token
from ..integrations import MattermostClient, MattermostError, MattermostTokenInvalidError
from ..mm_errors import RECONNECT_REQUIRED_DETAIL, permanent_mm_detail
from ..models import Card, ConnectedAccount, User
from ..models.account import AccountProvider, AccountStatus
from ..models.audit_event import AuditEventType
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
    require_terms_accepted,
    require_user,
    settings_dep,
)

router = APIRouter(tags=["outgoing-posts"])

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
        state=op.state,
        content=op.content,
        scheduled_at=op.scheduled_at,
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


@router.get("/api/cards/{card_id}/draft")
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


@router.put("/api/cards/{card_id}/draft")
@limiter.limit("60/minute")
async def put_draft(
    request: Request,
    card_id: uuid.UUID,
    body: DraftWrite,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> DraftRead:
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


@router.delete("/api/cards/{card_id}/draft", status_code=204)
async def delete_draft(
    card_id: uuid.UUID,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> None:
    await _ensure_card(session, user.id, card_id)
    await ops.delete_draft(session, user.id, card_id)
    await session.commit()


@router.get("/api/drafts")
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
    "/api/cards/{card_id}/scheduled-posts",
    status_code=201,
)
@limiter.limit("30/hour")
async def create_scheduled_post(
    request: Request,
    card_id: uuid.UUID,
    body: ScheduledPostCreate,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> ScheduledPostRead:
    if not body.content.strip() and not body.file_refs:
        raise HTTPException(
            status_code=400, detail="Geef een tekst op of voeg ten minste één bijlage toe."
        )
    card = await _ensure_card(session, user.id, card_id)

    # Snapshot the thread now so the runner has something to compare to at
    # fire-time. Without this, abort_on_thread_change is a no-op: the runner
    # exits early when baseline is null. Snapshot failures are non-fatal
    # (token expired etc) - the post is still scheduled, but abort-on-change
    # won't fire. The user sees a successful schedule either way.
    thread_baseline = None
    if body.abort_on_thread_change:
        mm = await _maybe_build_mm_client(session, user.id, card.account_id)
        if mm is not None:
            try:
                thread_baseline = await _snapshot_thread_baseline(mm, card)
            except MattermostTokenInvalidError:
                # Don't fail the schedule for an expired token at create-time;
                # tick-loop will surface it as state=failed when fire-time hits.
                thread_baseline = None
            except Exception:  # noqa: BLE001 - baseline snapshot is best-effort, never block schedule
                thread_baseline = None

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


def _http_from_mm_error(exc: MattermostError) -> HTTPException:
    """A permanent MM rejection (400/403/404/413) surfaces as that same 4xx with a
    clear Dutch reason; everything else (5xx, timeouts, no status) is a 502 upstream
    error. Shared by the resolve and direct-send paths so a rejection reads the same."""
    status = exc.status_code
    detail = permanent_mm_detail(status)
    if status is None or detail is None:
        return HTTPException(
            status_code=502, detail=f"Mattermost gaf een fout terug ({type(exc).__name__})."
        )
    return HTTPException(status_code=status, detail=detail)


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
        raise _http_from_mm_error(exc) from exc


@router.get("/api/new-message-draft/{draft_id}")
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


@router.post("/api/new-message-draft", status_code=201)
@limiter.limit("60/minute")
async def create_new_message_draft(
    request: Request,
    body: NewMessageDraftWrite,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> NewMessageDraftRead:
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


@router.put("/api/new-message-draft/{draft_id}")
@limiter.limit("60/minute")
async def update_new_message_draft(
    request: Request,
    draft_id: uuid.UUID,
    body: NewMessageDraftWrite,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> NewMessageDraftRead:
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


@router.delete("/api/new-message-draft/{draft_id}", status_code=204)
async def delete_new_message_draft(
    draft_id: uuid.UUID,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> None:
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


@router.post("/api/scheduled-posts", status_code=201)
@limiter.limit("30/hour")
async def create_new_message_scheduled_post(
    request: Request,
    body: NewMessageScheduledCreate,
    user: Annotated[User, Depends(require_terms_accepted)],
    session: Annotated[AsyncSession, Depends(db_session)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> ScheduledPostRead:
    _client, target = await _validate_and_resolve(body, user, session, settings)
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


@router.post("/api/messages", status_code=201)
@limiter.limit("30/minute")
async def create_message(
    request: Request,
    body: NewMessageCreate,
    user: Annotated[User, Depends(require_terms_accepted)],
    session: Annotated[AsyncSession, Depends(db_session)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> MessageSentResponse:
    if get_settings().dry_run:
        raise HTTPException(
            status_code=503,
            detail=(
                "De server staat in read-only-modus (WAGGLE_DRY_RUN=1). "
                "Schrijfacties naar Mattermost zijn uitgeschakeld."
            ),
        )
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
        raise _http_from_mm_error(exc) from exc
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

    Non-fatal by design: schedule-create works even without a usable MM
    account (abort-on-change is best-effort)."""
    if not account_id:
        return None
    settings = get_settings()
    q = select(ConnectedAccount).where(
        ConnectedAccount.id == account_id,
        ConnectedAccount.user_id == user_id,
    )
    account = (await session.execute(q)).scalar_one_or_none()
    if account is None or account.status != AccountStatus.OK or not account.base_url:
        return None
    from ..security import mm_api_base_url

    token = decrypt_token(account.token_encrypted, settings.secret_key.get_secret_value())
    return MattermostClient(mm_api_base_url(account.base_url), token)


async def _snapshot_thread_baseline(mm: MattermostClient, card: Card) -> dict | None:
    """Resolve the card's thread root and snapshot reply ids + update_at.

    The runner (`scheduled_runner._detect_thread_change`) compares this
    snapshot to the live thread on tick-time. Shape:
      {
        "root_post_id": str,
        "root_update_at_ms": int,
        "reply_ids": list[str],            # in MM's reported order
        "reply_update_at_ms": list[int],   # parallel to reply_ids
      }
    """
    sd = card.source_data or {}
    root_id = card.thread_root_id or sd.get("thread_root_id") or card.source_id
    if not root_id:
        return None
    thread = await mm.get_thread(root_id)
    posts = thread.get("posts") or {}
    order = thread.get("order") or list(posts.keys())
    root = posts.get(root_id) or {}
    if not root:
        return None
    reply_ids = [
        pid for pid in order if pid != root_id and (posts.get(pid) or {}).get("root_id") == root_id
    ]
    reply_updates = [int((posts.get(pid) or {}).get("update_at") or 0) for pid in reply_ids]
    return {
        "root_post_id": root_id,
        "root_update_at_ms": int(root.get("update_at") or 0),
        "reply_ids": reply_ids,
        "reply_update_at_ms": reply_updates,
    }


@router.get("/api/scheduled-posts")
async def list_scheduled_posts(
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
    state: Annotated[
        str | None, Query(pattern=r"^(pending|cancelled|failed|sent|everything|all)$")
    ] = None,
) -> ScheduledPostList:
    rows = await ops.list_all_scheduled(session, user.id, state_filter=state)
    return ScheduledPostList(items=[_serialize_scheduled(r) for r in rows])


@router.get("/api/cards/{card_id}/scheduled-posts")
async def list_scheduled_for_card(
    card_id: uuid.UUID,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
    include_terminal: Annotated[bool, Query()] = False,
) -> ScheduledPostList:
    await _ensure_card(session, user.id, card_id)
    rows = await ops.list_scheduled_for_card(
        session, user.id, card_id, include_terminal=include_terminal
    )
    return ScheduledPostList(items=[_serialize_scheduled(r) for r in rows])


@router.delete("/api/scheduled-posts/{op_id}", status_code=204)
async def cancel_scheduled_post(
    op_id: uuid.UUID,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> None:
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


@router.patch("/api/scheduled-posts/{op_id}")
async def patch_scheduled_post(
    op_id: uuid.UUID,
    body: ScheduledPostPatch,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> ScheduledPostRead:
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


@router.post("/api/scheduled-posts/{op_id}/send-now")
async def send_scheduled_now(
    op_id: uuid.UUID,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> ScheduledPostRead:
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


@router.post("/api/scheduled-posts/wipe-done")
async def wipe_done(
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> WipeDoneResponse:
    deleted = await ops.wipe_done(session, user.id)
    await session.commit()
    return WipeDoneResponse(deleted=deleted)


# ---------- Outgoing-file uploads -------------------------------------------


@router.post("/api/outgoing-files", status_code=201)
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


@router.delete("/api/outgoing-files/{ref}", status_code=204)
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
