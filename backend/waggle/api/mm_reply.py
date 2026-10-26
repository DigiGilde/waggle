"""Replying to an unread Mattermost message, now or later.

The Postvak's write counterpart to `mm_unread`. A reply here belongs to no card:
the thread it answers travels on the outgoing row as `root_id`, which is what a
scheduled reply needs at fire time and what the outbox reads to show it as a
reply (see WDR-0011).

Every endpoint is account-scoped and checks the caller's own membership of the
named channel before any lookup of the post, for the same reason the read side
does: a caller must not be able to name a channel it is not in.

The `detail` strings are Dutch: the composer renders them verbatim.
"""

from __future__ import annotations

import uuid
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field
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
from ..models import User
from ..models.audit_event import AuditEventType
from ..models.outgoing_post import ChannelType
from ..schemas._types import UtcDatetime
from ..schemas.outgoing_post import DraftList, DraftRead, ScheduledPostRead
from ..services import audit_service, mm_targets_service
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
from .mm_shared import map_mm_errors, membership_map, require_member
from .outgoing_posts import (
    _resolve_target_or_http,
    _serialize_draft,
    _serialize_scheduled,
    _verify_account_owned,
    snapshot_thread,
)
from .rate_limits import RATE_LIMITED

router = APIRouter(prefix="/mm", tags=["messages"])
draft_router = APIRouter(prefix="/mm", tags=["drafts"])

MmIdField = Annotated[str, Field(pattern=MM_ID_PATTERN)]
MmIdQuery = Annotated[str, Query(pattern=MM_ID_PATTERN)]


class PostvakReply(BaseModel):
    """A reply to one unread message. `post_id` is the message being answered,
    not the thread root: the root is derived from it, so a client cannot aim a
    reply at a thread it never saw. `extra` is forbidden so a card-only flag
    (mark_card_done_on_send) is a loud 422 rather than a silent no-op - there is
    no card here to complete."""

    model_config = ConfigDict(extra="forbid")

    account_id: uuid.UUID
    channel_id: MmIdField
    post_id: MmIdField
    message: str = Field(default="", max_length=200_000)
    # Local parked-file refs from POST /api/outgoing-files, not MM file ids.
    file_refs: list[str] = Field(default_factory=list, max_length=MAX_FILE_REFS)
    # Forwarded to Mattermost as pending_post_id, so a retry after a lost
    # response does not double-post.
    idempotency_key: str | None = Field(
        default=None, min_length=8, max_length=64, pattern=r"^[A-Za-z0-9_-]+$"
    )


class PostvakReplyScheduled(PostvakReply):
    scheduled_at: UtcDatetime
    sequence: int = Field(default=0, ge=0)
    # Anchored on the stored root rather than on a card, so a Postvak reply gets
    # the same guard a card reply has.
    abort_on_thread_change: bool = False


class PostvakReplyDraftCreate(BaseModel):
    """A new concept of a reply to the thread `root_id`. A thread may hold
    several; each is addressed by its own id from then on. Sending resolves the
    thread from the message again, as any Postvak reply does."""

    model_config = ConfigDict(extra="forbid")

    account_id: uuid.UUID
    channel_id: MmIdField
    root_id: MmIdField
    content: str = Field(default="", max_length=200_000)
    file_refs: list[str] | None = Field(default=None, max_length=MAX_FILE_REFS)
    # Only for the Concepten list, which draws the row without a Mattermost call.
    channel_type: ChannelType | None = None
    channel_display_name: str | None = Field(default=None, max_length=255)
    team_display_name: str | None = Field(default=None, max_length=255)


class PostvakReplyDraftUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    content: str = Field(default="", max_length=200_000)
    # None leaves the attachments untouched, [] clears them (see DraftWrite).
    file_refs: list[str] | None = Field(default=None, max_length=MAX_FILE_REFS)


class PostvakReplyResponse(BaseModel):
    post_id: str
    channel_id: str
    root_id: str
    # The row in Uitgaande post this reply is now recorded as.
    outgoing_id: uuid.UUID
    created_at: int


def _require_message(body: PostvakReply) -> None:
    if not body.message.strip() and not body.file_refs:
        raise HTTPException(
            status_code=400, detail="Geef een tekst op of voeg ten minste één bijlage toe."
        )


async def _thread_root(client: MattermostClient, channel_id: str, post_id: str) -> str:
    """The root of the thread `post_id` sits in. A post that is not a reply is
    its own root. Only reached after the membership check."""
    post: dict[str, Any] = await client.get_post(post_id)
    if as_str(post.get("channel_id")) != channel_id:
        raise HTTPException(status_code=400, detail="Dit bericht hoort niet bij dit kanaal.")
    return as_str(post.get("root_id")) or post_id


async def _prepare(
    body: PostvakReply,
    user: User,
    session: AsyncSession,
    settings: Settings,
) -> tuple[MattermostClient, mm_targets_service.ResolvedTarget, str]:
    """Shared preamble: own the account, be in the channel, resolve the thread.

    Ordering is the security contract. The account is resolved first (404 on a
    wrong owner), then the caller's own memberships decide whether this channel
    exists for them at all, and only then is the post fetched. `resolve_target`
    adds the names the outbox draws its row from; it reads caller-scoped lists
    only, so it cannot leak a channel either.
    """
    _require_message(body)
    client = await get_mm_client_for_card(session, settings, user.id, body.account_id)
    async with map_mm_errors():
        memberships = await membership_map(client)
        require_member(memberships, body.channel_id)
    target = await _resolve_target_or_http(
        client,
        user.id,
        body.account_id,
        channel_id=body.channel_id,
        dm_user_id=None,
        dry_run=settings.dry_run,
    )
    try:
        root_id = await _thread_root(client, body.channel_id, body.post_id)
    except MattermostTokenInvalidError as exc:
        raise HTTPException(status_code=401, detail=RECONNECT_REQUIRED_DETAIL) from exc
    except MattermostError as exc:
        raise http_from_mm_error(exc) from exc
    return client, target, root_id


@router.post("/reply", status_code=201, responses=RATE_LIMITED)
@limiter.limit("30/minute")
async def create_postvak_reply(
    request: Request,
    body: PostvakReply,
    user: Annotated[User, Depends(require_terms_accepted)],
    session: Annotated[AsyncSession, Depends(db_session)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> PostvakReplyResponse:
    """Reply to an unread Mattermost message, right now.

    Sent under your own Mattermost token, into the thread of the message named by
    `post_id` - a message that is not itself a reply starts its own thread.
    Nothing is saved in Mattermost and no card is created: the reply is recorded
    as a sent row in Uitgaande post, and `outgoing_id` names it. `file_refs` are
    refs from `POST /api/outgoing-files`, uploaded as part of the send.

    Answers the new post's id, its channel, the thread root it landed in and the
    moment it was created, in milliseconds.

    400 for an empty message, a post that is not in this channel or a ref that is
    not yours; 401 when the linked token no longer works; 403 until the terms are
    accepted; 404 when the account is not yours or you are not in this channel;
    422 on an id that is not a Mattermost id; 503 while the server runs with
    `WAGGLE_DRY_RUN=1`. Rate limit: 30/minute.
    """
    refuse_dry_run(settings)
    client, target, root_id = await _prepare(body, user, session, settings)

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
            message=body.message,
            root_id=root_id,
            file_ids=file_ids,
            pending_post_id=body.idempotency_key,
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

    record = await ops.record_sent_message(
        session,
        user.id,
        account_id=target.account_id,
        channel_id=target.channel_id,
        channel_type=target.channel_type,
        channel_display_name=target.channel_display_name,
        team_display_name=target.team_display_name,
        content=body.message,
        files=files,
        sent_post_id=post.id,
        root_id=root_id,
        idempotency_key=body.idempotency_key,
    )
    if files:
        await audit_service.emit_event(
            session,
            AuditEventType.OUTGOING_ATTACHMENT_SENT,
            {"count": len(files), "channel_id": target.channel_id, "mode": "postvak_reply"},
            user_id=user.id,
            ip_hash=_ip_hash(request, settings.secret_key.get_secret_value()),
        )
    # The bytes are in Mattermost now; the record keeps their names. Same rule as
    # the runner: a ref a live draft still holds is spared.
    await ops._delete_orphan_refs(session, {f["ref"] for f in files}, user.id)
    await session.commit()

    return PostvakReplyResponse(
        post_id=post.id,
        channel_id=target.channel_id,
        root_id=root_id,
        outgoing_id=record.id,
        created_at=post.create_at_ms,
    )


@router.post("/reply/scheduled", status_code=201, responses=RATE_LIMITED)
@limiter.limit("120/hour")
async def schedule_postvak_reply(
    request: Request,
    body: PostvakReplyScheduled,
    user: Annotated[User, Depends(require_terms_accepted)],
    session: Annotated[AsyncSession, Depends(db_session)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> ScheduledPostRead:
    """Queue a reply to an unread Mattermost message for later.

    The thread is resolved and stored now, because at fire time there is no card
    to resolve it from. The channel is checked against Mattermost now too, so a
    channel you cannot post in fails here rather than in hours.

    With `abort_on_thread_change` that same thread is snapshotted now and the
    send is abandoned if the conversation moved on - a new or edited reply, or an
    edit of the message being answered. Best effort: a snapshot that fails leaves
    the reply scheduled without the guard.

    400 on an empty message, a post that is not in this channel, a time in the
    past or a ref that is not yours; 401 when the linked token no longer works;
    403 until the terms are accepted; 404 when the account is not yours or you
    are not in this channel; 422 on an id that is not a Mattermost id.
    Rate limit: 120/hour.
    """
    client, target, root_id = await _prepare(body, user, session, settings)

    # Best-effort, exactly as the card path: a baseline the token can no longer
    # fetch must not cost the user the scheduled reply. Without one the runner
    # sends rather than cancels.
    thread_baseline = None
    if body.abort_on_thread_change:
        try:
            thread_baseline = await snapshot_thread(client, root_id)
        except Exception:  # noqa: BLE001 - baseline snapshot never blocks the schedule
            thread_baseline = None

    try:
        op = await ops.create_scheduled_new_message(
            session,
            user.id,
            account_id=target.account_id,
            channel_id=target.channel_id,
            channel_type=target.channel_type,
            channel_display_name=target.channel_display_name,
            team_display_name=target.team_display_name,
            content=body.message,
            scheduled_at=body.scheduled_at,
            file_refs=body.file_refs,
            sequence=body.sequence,
            idempotency_key=body.idempotency_key,
            root_id=root_id,
            abort_on_thread_change=body.abort_on_thread_change,
            thread_baseline=thread_baseline,
        )
    except ops.ScheduledAtInPastError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ops.FileRefMissingError as exc:
        raise HTTPException(
            status_code=400, detail=f"Deze bijlage is niet gevonden: {exc}"
        ) from exc
    await session.commit()
    return _serialize_scheduled(op)


# ---------- The concepts of a reply -----------------------------------------


@draft_router.get("/reply-drafts")
async def list_postvak_reply_drafts(
    account_id: uuid.UUID,
    root_id: MmIdQuery,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> DraftList:
    """Your concepts of replies to this thread, newest edit first."""
    rows = await ops.list_reply_drafts(session, user.id, account_id, root_id)
    return DraftList(items=[_serialize_draft(op) for op in rows])


@draft_router.post("/reply-drafts", status_code=201, responses=RATE_LIMITED)
@limiter.limit("60/minute")
async def create_postvak_reply_draft(
    request: Request,
    body: PostvakReplyDraftCreate,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> DraftRead:
    """Start the concept of a reply you are typing in the Postvak.

    Answers 201 with the concept, including the id the other routes take. It
    shows in Concepten, where it can be finished after the message it answers
    has been read. Nothing here reaches Mattermost; the thread is checked when
    the reply is sent.

    400 for an `account_id` that is not yours or a ref that does not exist.
    Rate limit: 60/minute.
    """
    await _verify_account_owned(session, user.id, body.account_id)
    try:
        op = await ops.create_reply_draft(
            session,
            user.id,
            account_id=body.account_id,
            channel_id=body.channel_id,
            root_id=body.root_id,
            content=body.content,
            file_refs=body.file_refs,
            channel_type=body.channel_type,
            channel_display_name=body.channel_display_name,
            team_display_name=body.team_display_name,
        )
    except ops.FileRefMissingError as exc:
        raise HTTPException(
            status_code=400, detail=f"Deze bijlage is niet gevonden: {exc}"
        ) from exc
    await session.commit()
    await session.refresh(op)
    return _serialize_draft(op)


@draft_router.get("/reply-drafts/{draft_id}")
async def get_postvak_reply_draft(
    draft_id: uuid.UUID,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> DraftRead:
    """One concept of a reply. 404 when it is gone (deleted or sent)."""
    op = await ops.get_reply_draft(session, user.id, draft_id)
    if op is None:
        raise HTTPException(status_code=404, detail="Dit concept is niet gevonden.")
    return _serialize_draft(op)


@draft_router.put("/reply-drafts/{draft_id}", responses=RATE_LIMITED)
@limiter.limit("60/minute")
async def update_postvak_reply_draft(
    request: Request,
    draft_id: uuid.UUID,
    body: PostvakReplyDraftUpdate,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> DraftRead:
    """Replace a concept's text, and its attachments unless `file_refs` is
    left out. The composer calls this while you type.

    404 when the concept is gone (deleted or sent), 400 for a ref that does not
    exist. Rate limit: 60/minute.
    """
    try:
        op = await ops.update_reply_draft(
            session, user.id, draft_id, content=body.content, file_refs=body.file_refs
        )
    except ops.FileRefMissingError as exc:
        raise HTTPException(
            status_code=400, detail=f"Deze bijlage is niet gevonden: {exc}"
        ) from exc
    if op is None:
        raise HTTPException(status_code=404, detail="Dit concept is niet gevonden.")
    await session.commit()
    await session.refresh(op)
    return _serialize_draft(op)


@draft_router.delete("/reply-drafts/{draft_id}", status_code=204)
async def delete_postvak_reply_draft(
    draft_id: uuid.UUID,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> None:
    """Throw away a concept of a reply. 204, no body.

    Idempotent. Files the concept held are released with it, unless a
    scheduled post still refers to them.
    """
    await ops.delete_reply_draft(session, user.id, draft_id)
    await session.commit()
