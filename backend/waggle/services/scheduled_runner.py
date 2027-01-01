"""Tick-loop that fires scheduled MM replies once their scheduled_at is reached.

Mirrors the cleanup_runner pattern (claim-via-state, race-guard against
cancel via DB-status, own asyncio.Lock) but with MM upload + post-create
on the wire side.

Per-card sequencing: rows for the same card are processed in
(scheduled_at, sequence) order with a 1-2 s gap between sends to avoid MM
rate-limits. Cross-card work runs in parallel up to a small cap.
"""

from __future__ import annotations

import asyncio
import uuid
from datetime import timedelta
from typing import Any

import httpx
import structlog
from sqlalchemy import and_, func, or_, select, update

from .. import crypto
from ..config import get_settings
from ..db import session_scope
from ..integrations import MattermostClient, MattermostTokenInvalidError
from ..integrations.mattermost import MattermostError, client_factory
from ..mm_errors import PERMANENT_MM_DETAIL, PERMANENT_MM_STATUSES
from ..models import Card, ConnectedAccount, OutgoingPost
from ..models.account import AccountStatus
from ..models.audit_event import AuditEventType
from ..models.base import utcnow
from ..models.card import CardCleanupStatus, CardTrack
from ..models.outgoing_post import CancellationReason, OutgoingDestination, OutgoingState
from ..security import mm_api_base_url, validate_base_url_safe
from . import account_service, audit_service, outgoing_post_service
from .sync_service import _sanitize_error

log = structlog.get_logger(__name__)

# Tick interval. 60s gives minute-precision; lower bound to fire-after-deadline
# is tick + ~60s.
SCHEDULED_TICK_SECONDS = 60

# Backoff schedule for transient failures: one delay per retry after the first
# attempt.
BACKOFF_MINUTES = (1, 2, 5, 15, 60)
MAX_ATTEMPTS = len(BACKOFF_MINUTES) + 1

# Reason shown when a message fails after exhausting the transient-retry backoff:
# a Dutch, actionable reason (WCAG 3.3.3), while the technical string stays in
# last_error. Permanent MM rejections use mm_errors.PERMANENT_MM_DETAIL instead.
_TRANSIENT_EXHAUSTED_DETAIL = (
    "Mattermost was tijdelijk niet bereikbaar. Het bericht is na meerdere pogingen niet verzonden."
)

# Same path, different cause: the server was reachable, its stored token was not
# readable. Saying "tijdelijk niet bereikbaar" would send the user looking at
# Mattermost instead of at the koppeling.
_ACCOUNT_UNREADABLE_DETAIL = (
    "De opgeslagen Mattermost-koppeling kon niet worden gelezen. "
    "Koppel de server opnieuw in Instellingen."
)

# Transport failures where the request may have reached MM but the response was
# lost (timeout or reset after send). A backoff retry lands outside MM's ~30s
# pending_post_id dedupe window and could double-post, so the row stays 'sending'
# until _check_delivery has looked in the channel. Connect-phase failures
# (ConnectError/ConnectTimeout) never reached MM and stay on the retry path.
_AMBIGUOUS_TRANSPORT_ERRORS = (
    httpx.ReadTimeout,
    httpx.WriteTimeout,
    httpx.ReadError,
    httpx.WriteError,
    httpx.RemoteProtocolError,
)

_DELIVERY_UNCERTAIN_DETAIL = (
    "De verbinding viel weg tijdens het verzenden en Waggle kon niet nagaan of het "
    "bericht is aangekomen. Controleer het kanaal voordat je opnieuw verstuurt."
)

_INTERRUPTED_DETAIL = "Het verzenden is onderbroken."

# How long after handing a post over we look whether it arrived. Longer than our
# own timeouts plus the time Mattermost may still be working on the request.
DELIVERY_CHECK_AFTER = timedelta(minutes=2)

# How long we keep looking while Mattermost cannot be asked.
DELIVERY_CHECK_GIVE_UP = timedelta(hours=1)

# Mattermost's clock may run behind ours.
_CLOCK_MARGIN = timedelta(minutes=5)

# Per-card serialization gap to avoid hammering MM.
PER_CARD_SEND_GAP_SECONDS = 1.0

# Max concurrent cards processed in one tick.
MAX_PARALLEL_CARDS = 4

# Own lock - explicitly NOT shared with sync_runner so a slow full-sync can't
# block a scheduled send (and vice-versa).
_scheduled_lock = asyncio.Lock()


class _ClientUnavailableError(Exception):
    """The row's client could not be built *right now* - retry, do not settle.

    Distinct from "no usable account", which is a property of the stored row and
    stays terminal. A refused base_url is usually a DNS blip (the SSRF guard
    refuses a name that does not resolve) and an unreadable token can be a key
    rotation mid-flight; neither reached Mattermost, so a retry cannot double-post.

    `exhausted_detail` is what the user reads if the retries run out, so it has
    to name the cause the raise site knows about - the default blames the
    connection, which is wrong for a token that would not decrypt.
    """

    def __init__(self, message: str, *, exhausted_detail: str = _TRANSIENT_EXHAUSTED_DETAIL):
        super().__init__(message)
        self.exhausted_detail = exhausted_detail


# ---------- Phase 1: claim due rows ----------------------------------------


async def _claim_due_rows() -> list[uuid.UUID]:
    """Find rows past scheduled_at, flip them to state='sending', commit.

    The flip is a conditional UPDATE per row (WHERE state='scheduled'): a cancel
    or edit that committed after the SELECT wins, and a second process sharing
    the DB cannot claim the same row twice.

    After commit, /api/scheduled-posts/{id} DELETE returns 410 because the
    cancel service refuses to act on state='sending'.
    """
    async with session_scope() as s:
        now = utcnow()
        q = (
            select(OutgoingPost.id)
            .where(
                and_(
                    OutgoingPost.state == OutgoingState.SCHEDULED,
                    OutgoingPost.scheduled_at.isnot(None),
                    OutgoingPost.scheduled_at <= now,
                    _not_held(now),
                )
            )
            .order_by(OutgoingPost.scheduled_at.asc(), OutgoingPost.sequence.asc())
        )
        due_ids = list((await s.execute(q)).scalars().all())
        # The filter writes: _try_claim is the conditional UPDATE. Returning from
        # inside the block is fine - session_scope commits on context exit, which
        # runs before the caller sees the value.
        return [op_id for op_id in due_ids if await _try_claim(s, op_id)]


def _not_held(now):
    return or_(OutgoingPost.editing_until.is_(None), OutgoingPost.editing_until <= now)


async def _try_claim(s, op_id: uuid.UUID) -> bool:
    """Conditional claim: only a still-scheduled row flips to 'sending'.

    Re-checks the edit hold too: one taken after the SELECT must still win.
    """
    res = await s.execute(
        update(OutgoingPost)
        .where(
            OutgoingPost.id == op_id,
            OutgoingPost.state == OutgoingState.SCHEDULED,
            _not_held(utcnow()),
        )
        # Empty until the post is handed to Mattermost, see _mark_handed_over.
        .values(state=OutgoingState.SENDING, last_attempt_at=None, updated_at=utcnow())
        .execution_options(synchronize_session=False)
    )
    return res.rowcount == 1


async def _mark_handed_over(op_id: uuid.UUID) -> bool:
    """Record, before the request, that Mattermost may have this post from now on.

    A 'sending' row without last_attempt_at was certainly not sent. False when the
    row is no longer ours to send.
    """
    async with session_scope() as s:
        res = await s.execute(
            update(OutgoingPost)
            .where(
                OutgoingPost.id == op_id,
                OutgoingPost.state == OutgoingState.SENDING,
                OutgoingPost.last_attempt_at.is_(None),
            )
            .values(last_attempt_at=utcnow())
            .returning(OutgoingPost.id)
            .execution_options(synchronize_session=False)
        )
        return res.scalar_one_or_none() is not None


# ---------- Delivery check --------------------------------------------------


async def _check_deliveries() -> None:
    """Settle the rows whose send was cut off: a lost connection or a restart."""
    async with session_scope() as s:
        q = select(OutgoingPost.id).where(
            OutgoingPost.state == OutgoingState.SENDING,
            func.coalesce(OutgoingPost.last_attempt_at, OutgoingPost.updated_at)
            <= utcnow() - DELIVERY_CHECK_AFTER,
        )
        ids = list((await s.execute(q)).scalars().all())
    sem = asyncio.Semaphore(MAX_PARALLEL_CARDS)

    async def _worker(op_id: uuid.UUID) -> None:
        async with sem:
            await _check_delivery(op_id)

    await asyncio.gather(*[_worker(op_id) for op_id in ids], return_exceptions=True)


async def _check_delivery(op_id: uuid.UUID) -> None:
    """Sent when the post is in the channel, retried when it is not or when it was
    never handed over.

    While Mattermost cannot be asked the row stays 'sending', so the next tick
    looks again and nothing is sent or edited in the meantime.
    """
    async with session_scope() as s:
        op = await s.get(OutgoingPost, op_id)
        if op is None:
            return
        handed_over_at = op.last_attempt_at
        files = list(op.files or [])
        user_id = op.user_id
        last_error = op.last_error
        card = await s.get(Card, op.card_id) if op.card_id else None
        channel_id = (card.source_data or {}).get("channel_id") if card else op.channel_id

    if handed_over_at is None:
        await _settle_retry(op_id, _INTERRUPTED_DETAIL, exhausted_detail=_INTERRUPTED_DETAIL)
        return
    try:
        client = await _build_mm_client_for_row(op_id, get_settings().secret_key.get_secret_value())
        if client is None or not channel_id:
            raise _ClientUnavailableError("no usable account or channel")
        post = await client.find_marked_post(
            channel_id, str(op_id), since=handed_over_at - _CLOCK_MARGIN
        )
    except Exception as exc:  # noqa: BLE001 - whatever went wrong, we still do not know
        log.warning("scheduled_delivery_unknown", op_id=op_id, error=_sanitize_error(exc))
        if utcnow() - handed_over_at >= DELIVERY_CHECK_GIVE_UP:
            await _settle_failed(op_id, _DELIVERY_UNCERTAIN_DETAIL, CancellationReason.MM_FAILURE)
        return

    log.info("scheduled_delivery_checked", op_id=op_id, arrived=post is not None)
    if post is None:
        await _settle_retry(op_id, last_error or _INTERRUPTED_DETAIL)
    else:
        await _settle_sent(op_id, post.id, post.update_at_ms, files, user_id, post.root_id)


# ---------- Phase 2: per-row send -------------------------------------------


async def _process_due_rows() -> None:
    ids = await _claim_due_rows()
    if not ids:
        return

    settings = get_settings()
    secret = settings.secret_key.get_secret_value()

    # Group so we can serialize within a card, and so that one client per group is safe.
    rows_by_target = await _group_rows_by_target(ids)
    sem = asyncio.Semaphore(MAX_PARALLEL_CARDS)

    async def _worker(
        target: tuple[uuid.UUID, uuid.UUID | None, uuid.UUID | None, str | None],
        op_ids: list[uuid.UUID],
    ) -> None:
        _user_id, card_id, _account_id, _channel_id = target
        async with sem:
            try:
                client_or_none = await _build_mm_client_for_row(op_ids[0], secret)
            except _ClientUnavailableError as exc:
                for op_id in op_ids:
                    await _settle_retry(
                        op_id, _sanitize_error(exc), exhausted_detail=exc.exhausted_detail
                    )
                return
            if client_or_none is None:
                # No usable account - mark these rows failed.
                for op_id in op_ids:
                    await _settle_failed(
                        op_id, "geen Mattermost-account gekoppeld", CancellationReason.TOKEN_EXPIRED
                    )
                return
            client = client_or_none
            for i, op_id in enumerate(op_ids):
                if i > 0:
                    await asyncio.sleep(PER_CARD_SEND_GAP_SECONDS)
                await _process_one(client, card_id, op_id)

    await asyncio.gather(
        *[_worker(target, op_ids) for target, op_ids in rows_by_target.items()],
        return_exceptions=True,
    )


async def _build_mm_client_for_row(op_id: uuid.UUID, secret: str) -> MattermostClient | None:
    """Return a MattermostClient for the row's own account.

    Two ways to not get one, and they settle differently: None means the row has
    no usable account (no row, no account_id, an account that is gone, not OK or
    has no base_url) and is terminal, while _ClientUnavailableError means the
    account is fine but the client could not be built this tick.

    Identity comes from the row, never from the card. The card is not what we are
    sending, and a new message will not have one at all. The composite FK on
    (account_id, user_id) is what makes this safe: the account is provably the row
    owner's, so the token that sends a row can never be someone else's.
    """
    async with session_scope() as s:
        op = await s.get(OutgoingPost, op_id)
        if op is None:
            return None
        user_id = op.user_id
        account_id = op.account_id

    if not account_id:
        return None
    async with session_scope() as s:
        account = (
            await s.execute(
                select(ConnectedAccount).where(
                    ConnectedAccount.id == account_id,
                    ConnectedAccount.user_id == user_id,
                )
            )
        ).scalar_one_or_none()

    return build_client_for_account(account, secret) if account else None


def build_client_for_account(account: ConnectedAccount, secret: str) -> MattermostClient | None:
    """None and _ClientUnavailableError mean what _build_mm_client_for_row says."""
    if account.status != AccountStatus.OK:
        return None
    factory = client_factory()
    if factory is not None:
        return factory()
    base_url = mm_api_base_url(account.base_url) if account.base_url else ""
    if not base_url:
        return None
    try:
        validate_base_url_safe(base_url)
    except ValueError as exc:
        raise _ClientUnavailableError(f"base_url refused: {exc}") from exc
    try:
        token = crypto.decrypt_token(
            account.token_encrypted,
            secret,
            secret_legacy=get_settings().secret_key_legacy.get_secret_value() or None,
        )
    # Broad on purpose: fernet and the key decoding raise from two libraries.
    except Exception as exc:
        raise _ClientUnavailableError(
            "token could not be decrypted", exhausted_detail=_ACCOUNT_UNREADABLE_DETAIL
        ) from exc
    return MattermostClient(base_url, token)


async def _group_rows_by_target(
    ids: list[uuid.UUID],
) -> dict[tuple[uuid.UUID, uuid.UUID | None, uuid.UUID | None, str | None], list[uuid.UUID]]:
    """Group ids by (user_id, card_id, account_id, channel_id), preserving order.

    Grouping by card serializes the sends within one thread. account_id is in the key
    because the worker builds ONE client per group and reuses it for every row in it, so
    a group has to be single-account. fk_outgoing_card_user makes a card group one
    *owner*; that it is also one *account* rests on account_id being copied off the card
    at creation and never changed afterwards - an invariant nothing enforces. Keying on
    it means the grouping cannot go wrong even if that ever stops holding, and it is
    what the new message will need anyway.
    """
    out: dict[
        tuple[uuid.UUID, uuid.UUID | None, uuid.UUID | None, str | None], list[uuid.UUID]
    ] = {}
    async with session_scope() as s:
        for op_id in ids:
            op = await s.get(OutgoingPost, op_id)
            if op is None:
                continue
            # user_id and channel_id join the key so a new-message row groups by its own
            # channel (not by the NULL card_id, which would lump every new-message row of
            # one account together) and so one user's expired token cannot fail another
            # user's rows - two users can share a channel_id (a mutual DM).
            out.setdefault((op.user_id, op.card_id, op.account_id, op.channel_id), []).append(op_id)
    return out


async def _mark_all_failed(ids: list[uuid.UUID], reason: CancellationReason, detail: str) -> None:
    async with session_scope() as s:
        for op_id in ids:
            op = await s.get(OutgoingPost, op_id)
            if op is None or op.state != OutgoingState.SENDING:
                continue
            op.state = OutgoingState.FAILED
            op.cancellation_reason = reason
            op.cancellation_detail = detail
            op.last_attempt_at = utcnow()
            op.updated_at = utcnow()


# ---------- One-row pipeline ------------------------------------------------


async def _process_one(
    client: MattermostClient, card_id: uuid.UUID | None, op_id: uuid.UUID
) -> None:
    """Run abort-check, file uploads, post-create for a single claimed row.

    A card row takes its channel from the card and resolves its thread root there; a
    card-less row takes both from itself, including the root a Postvak reply stored
    when it was composed. A channel-destined card row resolves no root at all: it
    posts alongside the thread, not into it.
    """
    # Re-load fresh so we see the latest attempts/error counters.
    async with session_scope() as s:
        op = await s.get(OutgoingPost, op_id)
        if op is None or op.state != OutgoingState.SENDING:
            return
        # Snapshot the bits we need outside the session.
        content = op.content
        files = list(op.files or [])
        row_user_id = op.user_id
        abort_on_change = op.abort_on_thread_change
        baseline = op.thread_baseline
        attempts = op.sending_attempts
        destination = op.destination
        stored_root_id = op.root_id
        if card_id is not None:
            card = await s.get(Card, card_id)
            if card is None:
                return
            # Trusts the card's channel to be write-once (see WDR-0007). A future
            # re-sync that refreshes channel metadata on an existing card would
            # silently redirect this row.
            channel_id = (card.source_data or {}).get("channel_id")
        else:
            channel_id = op.channel_id
        # A card-less sendable row always has a channel (the invariant), so in
        # practice this only fires for a card whose channel-id went missing.
        if not channel_id:
            await _settle_failed(op_id, "kaart mist kanaal-id", CancellationReason.MM_FAILURE)
            return

    # Abort-on-thread-change: compare baseline to live thread. Only for a row that
    # is actually going into the thread it watched - a card row says so through
    # destination, a card-less one through the root it stored, and a row landing at
    # channel level must not be cancelled by a thread it is not joining.
    targets_thread = (
        destination is OutgoingDestination.THREAD if card_id is not None else bool(stored_root_id)
    )
    if abort_on_change and baseline is not None and targets_thread:
        try:
            changed = await _detect_thread_change(client, baseline)
        except MattermostTokenInvalidError:
            await _handle_token_invalid([op_id])
            return
        except Exception as exc:  # noqa: BLE001 - any verify failure routes to retry path
            # Treat any other error as "can't verify" -> retry path.
            await _settle_retry(op_id, _sanitize_error(exc))
            return
        if changed is not None:
            await _settle_cancelled(op_id, CancellationReason.THREAD_CHANGED, changed)
            return

    # Upload files to MM (lazy: may have been done partially in a prior attempt).
    # Persist the mm_file_id memos back onto the row after any upload work, so a
    # retry (here or at a later step) reuses them instead of re-uploading and
    # posting a duplicate attachment.
    try:
        file_ids = await _upload_files_for_post(client, channel_id, files, row_user_id)
    except MattermostTokenInvalidError:
        await _persist_files_memo(op_id, files)
        await _handle_token_invalid([op_id])
        return
    except FileMissingOnDiskError as exc:
        await _settle_failed(
            op_id, f"lokaal bestand niet meer aanwezig: {exc}", CancellationReason.MM_FAILURE
        )
        return
    except MattermostError as exc:
        await _persist_files_memo(op_id, files)
        await _settle_mm_error(op_id, exc)
        return
    await _persist_files_memo(op_id, files)

    # Resolve thread root and create the post. A thread-destined card row asks the
    # card for its root; a card-less row was given one when it was composed, and
    # has nothing left to ask hours later. Everything else posts at channel level.
    root_id: str | None = stored_root_id
    if card_id is not None and destination is OutgoingDestination.THREAD:
        try:
            root_id = await _resolve_thread_root_for_send(client, card_id)
        except MattermostTokenInvalidError:
            await _handle_token_invalid([op_id])
            return
        except Exception as exc:  # noqa: BLE001 - one bad op must not stop the tick
            await _settle_retry(op_id, _sanitize_error(exc))
            return

    if not await _mark_handed_over(op_id):
        return
    try:
        post = await client.create_post(
            channel_id=channel_id,
            message=content,
            root_id=root_id,
            file_ids=file_ids,
            # Stable per row, so a fast re-send after an interrupted attempt dedupes
            # at Mattermost (short cache) instead of double-posting.
            pending_post_id=str(op_id),
            marker=str(op_id),
        )
    except MattermostTokenInvalidError:
        await _handle_token_invalid([op_id])
        return
    except MattermostError as exc:
        # Permanent statuses fail without retry; transient ones back off.
        await _settle_mm_error(op_id, exc)
        return
    except _AMBIGUOUS_TRANSPORT_ERRORS as exc:
        # Stays 'sending': _check_delivery finds out whether it arrived.
        async with session_scope() as s:
            await s.execute(
                update(OutgoingPost)
                .where(OutgoingPost.id == op_id)
                .values(last_error=_sanitize_error(exc))
            )
        return
    except Exception as exc:  # noqa: BLE001 - one bad op must not stop the tick
        await _settle_retry(op_id, _sanitize_error(exc))
        return

    # Success.
    await _settle_sent(op_id, post.id, post.update_at_ms, files, row_user_id, root_id)
    log.info("scheduled_post_sent", op_id=op_id, post_id=post.id, attempt=attempts + 1)


# ---------- Settle helpers --------------------------------------------------


async def _persist_files_memo(op_id: uuid.UUID, files: list[dict[str, Any]]) -> None:
    """Write the mm_file_id memos back onto the row so a retry does not re-upload."""
    if not files:
        return
    async with session_scope() as s:
        op = await s.get(OutgoingPost, op_id)
        if op is not None:
            op.files = files


async def _settle_sent(
    op_id: uuid.UUID,
    sent_post_id: str,
    sent_update_at_ms: int,
    files: list[dict[str, Any]],
    user_id: uuid.UUID,
    root_id: str | None = None,
) -> None:
    """Mark sent + clean up local files + optionally complete the card.

    Also patches thread_baseline of peer scheduled posts in the same thread so
    that abort_on_thread_change does not cancel them just because this post
    added a reply they didn't see at scheduling time. See
    `_patch_peer_baselines_after_send`.
    """
    mark_done = False
    card_id = None
    async with session_scope() as s:
        op = await s.get(OutgoingPost, op_id)
        if op is None:
            return
        op.state = OutgoingState.SENT
        op.sent_at = utcnow()
        op.sent_post_id = sent_post_id
        op.last_error = None
        op.last_attempt_at = utcnow()
        op.updated_at = utcnow()
        mark_done = bool(op.mark_card_done_on_send)
        card_id = op.card_id
        att_count = sum(1 for entry in files if entry.get("ref"))
        if att_count:
            await audit_service.emit_event(
                s,
                AuditEventType.OUTGOING_ATTACHMENT_SENT,
                {"count": att_count, "mode": "scheduled", "post_id": sent_post_id},
                user_id=user_id,
            )
        # A card-less row has no card to group peers by, so its peers are the
        # user's own scheduled replies into the same thread. A row that went to
        # channel level joined no thread and has no peers to patch.
        if card_id is not None or root_id:
            await _patch_peer_baselines_after_send(
                s,
                user_id=user_id,
                card_id=card_id,
                root_id=root_id,
                sent_op_id=op_id,
                sent_post_id=sent_post_id,
                sent_update_at_ms=sent_update_at_ms,
            )
    # File cleanup runs only after OutgoingState.SENT has committed. If it ran inside the
    # transaction and the process died before the commit, _check_delivery
    # could put this (already-sent) row back in the queue while its bytes were already gone, so
    # a resend could never find them. Anything left behind is a plain orphan the sweep
    # reaps. Not an unconditional delete: a still-scheduled draft may share a ref, and
    # this row is now terminal, so _delete_orphan_refs spares a ref still in use.
    refs = {entry["ref"] for entry in files if entry.get("ref")}
    if refs:
        async with session_scope() as s:
            await outgoing_post_service._delete_orphan_refs(s, refs, user_id)
    if mark_done and card_id is not None:
        await _mark_card_done_after_send(card_id)


async def _patch_peer_baselines_after_send(
    session,
    *,
    user_id: uuid.UUID,
    card_id: uuid.UUID | None,
    root_id: str | None,
    sent_op_id: uuid.UUID,
    sent_post_id: str,
    sent_update_at_ms: int,
) -> None:
    """Append the just-sent post to peer baselines so they don't see it as a
    new external reply.

    A user can schedule several posts into one thread - on the same card, or as
    several Postvak replies. When the first one fires, the live thread gains its
    reply. The second post's baseline still reflects the pre-send thread, so its
    abort_on_thread_change check would detect "1 nieuwe reactie sinds inplannen"
    and cancel - even though the "new" reply is one we just posted ourselves.

    Peers are the card's other rows, or - for a card-less row, which has no card
    to group by - this user's other rows into the same thread root. Both are then
    filtered on the baseline actually watching the root we posted into, so a peer
    on another thread is left alone.
    """
    scope = (
        OutgoingPost.card_id == card_id
        if card_id is not None
        else and_(OutgoingPost.user_id == user_id, OutgoingPost.card_id.is_(None))
    )
    q = select(OutgoingPost).where(
        and_(
            scope,
            OutgoingPost.id != sent_op_id,
            OutgoingPost.state.in_((OutgoingState.SCHEDULED, OutgoingState.SENDING)),
            OutgoingPost.abort_on_thread_change.is_(True),
            OutgoingPost.thread_baseline.isnot(None),
        )
    )
    peers = list((await session.execute(q)).scalars().all())
    for peer in peers:
        baseline = dict(peer.thread_baseline or {})
        if root_id and baseline.get("root_post_id") != root_id:
            continue
        reply_ids = list(baseline.get("reply_ids") or [])
        reply_updates = list(baseline.get("reply_update_at_ms") or [])
        if sent_post_id in reply_ids:
            # Idempotent: already patched in a prior send (e.g. retry of this
            # row that ended up succeeding twice in different ticks).
            continue
        reply_ids.append(sent_post_id)
        reply_updates.append(int(sent_update_at_ms or 0))
        baseline["reply_ids"] = reply_ids
        baseline["reply_update_at_ms"] = reply_updates
        peer.thread_baseline = baseline
        peer.updated_at = utcnow()


async def _mark_card_done_after_send(card_id: uuid.UUID) -> None:
    """Mark a card as 'completed' after a successful send.

    Branches on card.track; both mirror the manual action ('Markeer als
    gelezen' resp. Voltooi) and queue the MM unsave with cleanup_status=
    'pending' and a 10s undo window, so the source-side flag is cleared the
    same way a manual completion clears it.

    Idempotent: cards that are already in their target state are left alone.
    """
    from datetime import timedelta as _td

    async with session_scope() as s:
        card = await s.get(Card, card_id)
        if card is None:
            return
        if card.track == CardTrack.READING_LIST:
            if card.completed_at is not None:
                return
            pre_snap = {
                "track": "reading_list",
                "started_at": None,
                "was_reading_list_unread": True,
            }
            card.cleanup_undo_state = pre_snap
            card.completed_at = utcnow()
            card.viewed_at = utcnow()
            card.cleanup_status = CardCleanupStatus.PENDING
            card.cleanup_scheduled_at = utcnow() + _td(seconds=10)
            card.updated_at = utcnow()
            return
        if card.completed_at is not None:
            return
        pre_snap = {
            "track": card.track,
            "started_at": card.started_at.isoformat() if card.started_at else None,
        }
        card.cleanup_undo_state = pre_snap
        card.completed_at = utcnow()
        card.bubble_up_at = None
        card.viewed_at = utcnow()
        card.cleanup_status = CardCleanupStatus.PENDING
        card.cleanup_scheduled_at = utcnow() + _td(seconds=10)
        card.updated_at = utcnow()


async def _settle_cancelled(op_id: uuid.UUID, reason: CancellationReason, detail: str) -> None:
    async with session_scope() as s:
        op = await s.get(OutgoingPost, op_id)
        if op is None:
            return
        op.state = OutgoingState.CANCELLED
        op.cancellation_reason = reason
        op.cancellation_detail = detail
        op.updated_at = utcnow()


async def _settle_failed(
    op_id: uuid.UUID, detail: str, reason: CancellationReason, *, last_error: str | None = None
) -> None:
    """Terminal failure. `detail` is the user-facing (Dutch) reason; `last_error`
    keeps the sanitized technical string for support without leaking it to the UI."""
    async with session_scope() as s:
        op = await s.get(OutgoingPost, op_id)
        if op is None:
            return
        op.state = OutgoingState.FAILED
        op.cancellation_reason = reason
        op.cancellation_detail = detail
        if last_error is not None:
            op.last_error = last_error
        op.last_attempt_at = utcnow()
        op.updated_at = utcnow()


async def _settle_mm_error(op_id: uuid.UUID, exc: MattermostError) -> None:
    """Route an MM send failure. A permanent rejection (400/403/404/413) fails the
    row with a Dutch reason and no retry; anything else (429/5xx/timeout/network)
    takes the backoff retry path. 401 is handled by the caller before this."""
    if exc.status_code in PERMANENT_MM_STATUSES:
        await _settle_failed(
            op_id,
            PERMANENT_MM_DETAIL[exc.status_code],
            CancellationReason.MM_FAILURE,
            last_error=_sanitize_error(exc),
        )
    else:
        await _settle_retry(op_id, _sanitize_error(exc))


async def _settle_retry(
    op_id: uuid.UUID, error: str, *, exhausted_detail: str = _TRANSIENT_EXHAUSTED_DETAIL
) -> None:
    """Bump attempt counter; backoff into the future or mark failed if exhausted."""
    async with session_scope() as s:
        op = await s.get(OutgoingPost, op_id)
        if op is None:
            return
        op.sending_attempts += 1
        op.last_error = error
        op.last_attempt_at = utcnow()
        if op.sending_attempts >= MAX_ATTEMPTS:
            op.state = OutgoingState.FAILED
            op.cancellation_reason = CancellationReason.MM_FAILURE
            op.cancellation_detail = exhausted_detail
        else:
            backoff = BACKOFF_MINUTES[op.sending_attempts - 1]
            op.state = OutgoingState.SCHEDULED
            op.scheduled_at = utcnow() + timedelta(minutes=backoff)
        op.updated_at = utcnow()


async def _handle_token_invalid(op_ids: list[uuid.UUID]) -> None:
    """401 path: mark account expired + every affected row as failed.

    Each op carries account_id - use it to scope the status update to the
    one server whose token died, not every server the user connected.
    """
    async with session_scope() as s:
        for op_id in op_ids:
            op = await s.get(OutgoingPost, op_id)
            if op is None or op.state != OutgoingState.SENDING:
                continue
            # Mark only the affected server's account as expired. A re-read op
            # in SENDING always has an account_id whose row still exists (FK);
            # the falsy branch only hits legacy rows linked before account_id.
            if op.account_id:
                await account_service.mark_account_status_by_id(
                    s, op.account_id, AccountStatus.EXPIRED, "token invalid"
                )
            op.state = OutgoingState.FAILED
            op.cancellation_reason = CancellationReason.TOKEN_EXPIRED
            op.cancellation_detail = "Mattermost-sessie verlopen"
            op.last_attempt_at = utcnow()
            op.updated_at = utcnow()


# ---------- File upload + thread-root resolution ----------------------------

# The upload helper lives in outgoing_post_service so the immediate-reply route can
# share it; re-exported here under the names the runner and its tests already use.
FileMissingOnDiskError = outgoing_post_service.FileMissingOnDiskError
_upload_files_for_post = outgoing_post_service.upload_files_to_mm


async def _resolve_thread_root_for_send(client: MattermostClient, card_id: uuid.UUID) -> str:
    """Return cached card.thread_root_id; fetch + persist if missing.

    Mirrors api.cards._resolve_thread_root, kept local so the runner does not
    import from the API layer.
    """
    async with session_scope() as s:
        card = await s.get(Card, card_id)
        if card is None:
            raise FileMissingOnDiskError("card disappeared mid-tick")
        if card.thread_root_id:
            return card.thread_root_id
        source_id = card.source_id

    thread = await client.get_thread(source_id)
    order = thread.get("order") or []
    posts = thread.get("posts") or {}
    root_id: str | None = None
    for pid in order:
        p = posts.get(pid) or {}
        if not p.get("root_id"):
            root_id = pid
            break
    if root_id is None:
        root_id = source_id

    async with session_scope() as s:
        card = await s.get(Card, card_id)
        if card is not None:
            card.thread_root_id = root_id
            card.updated_at = utcnow()
    return root_id


async def _detect_thread_change(client: MattermostClient, baseline: dict[str, Any]) -> str | None:
    """Compare live thread to the baseline snapshot. Return change-detail or None.

    Returned strings are surfaced in the UI (Verzendproblemen banner +
    QueuedRow detail), so they're Dutch and self-contained.
    """
    root_id = baseline.get("root_post_id")
    if not root_id:
        return None
    thread = await client.get_thread(root_id)
    posts = thread.get("posts") or {}
    root = posts.get(root_id) or {}

    baseline_root_at = baseline.get("root_update_at_ms") or 0
    if int(root.get("update_at") or 0) != baseline_root_at:
        return "het hoofdbericht is gewijzigd"

    baseline_replies = list(baseline.get("reply_ids") or [])
    baseline_reply_updates = list(baseline.get("reply_update_at_ms") or [])
    live_replies = [
        pid for pid, p in posts.items() if pid != root_id and (p.get("root_id") == root_id)
    ]
    diff = len(live_replies) - len(baseline_replies)
    if diff > 0:
        return f"{diff} nieuwe reactie{'s' if diff != 1 else ''} sinds inplannen"
    if diff < 0:
        return f"{-diff} reactie{'s' if -diff != 1 else ''} verwijderd sinds inplannen"
    # Same count: compare each baseline id is still present + update_at unchanged.
    for idx, rid in enumerate(baseline_replies):
        if rid not in posts:
            return "een eerdere reactie is verwijderd"
        live_update = int((posts.get(rid) or {}).get("update_at") or 0)
        if idx < len(baseline_reply_updates) and live_update != baseline_reply_updates[idx]:
            return "een eerdere reactie is bewerkt"
    return None


# ---------- Lifespan helpers ------------------------------------------------


async def run_one_tick() -> None:
    """One-shot for tests + manual triggers; serialized via lock."""
    async with _scheduled_lock:
        await _check_deliveries()
        await _process_due_rows()


async def scheduled_loop() -> None:
    """Background loop, started from sync_runner.lifespan."""
    if get_settings().dry_run:
        log.info("scheduled_loop_disabled_dry_run")
        return
    log.info("scheduled_loop_started", interval=SCHEDULED_TICK_SECONDS)
    while True:
        try:
            await run_one_tick()
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            log.exception("scheduled_loop_error", error=_sanitize_error(exc))
        # CancelledError from sleep propagates to the caller and stops the loop.
        await asyncio.sleep(SCHEDULED_TICK_SECONDS)


__all__ = [
    "BACKOFF_MINUTES",
    "MAX_ATTEMPTS",
    "MAX_PARALLEL_CARDS",
    "PER_CARD_SEND_GAP_SECONDS",
    "SCHEDULED_TICK_SECONDS",
    "FileMissingOnDiskError",
    "build_client_for_account",
    "run_one_tick",
    "scheduled_loop",
]
