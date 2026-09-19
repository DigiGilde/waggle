"""Background maintenance loops, started from the lifespan in sync_runner:
cleanup_loop (fires the MM unsave once a card's undo window expires; the only
one that stands down in dry-run), audit_purge_loop, orphan_file_sweep_loop,
jti_purge_loop, session_purge_loop and retention_sweep_loop.

Cancel race-guard: cleanup_status flips to 'running' inside the transaction that
selects the due card, so a /cancel-cleanup arriving after that flush sees
'running' and returns 410 Gone rather than racing a mid-flight MM API call.
"""

from __future__ import annotations

import asyncio
import time
import uuid
from datetime import datetime, timedelta

import httpx
import structlog
from sqlalchemy import select

from .. import crypto
from ..config import get_settings
from ..db import session_scope
from ..integrations import MattermostClient, MattermostTokenInvalidError
from ..integrations.mattermost import MattermostError
from ..models import Card, ConnectedAccount, OutgoingPost, SettingsRow
from ..models.account import AccountStatus
from ..models.audit_event import AuditEventType
from ..models.base import utcnow
from ..models.card import CardCleanupStatus, CardSource
from ..security import mm_api_base_url, validate_base_url_safe
from . import (
    account_service,
    audit_service,
    outgoing_files,
    outgoing_post_service,
    retention_service,
)
from .audit_service import purge_old_audit_events
from .auth_service import purge_idle_oidc_sessions
from .oidc_jti_service import purge_old_logout_jtis
from .sync_service import _sanitize_error, purge_old_sync_logs

log = structlog.get_logger(__name__)

# Poll cadence. 2s is a good fit: with a 10s window the worst-case wait is
# 12s (user clicks at t=0, scheduled_at=t+10, last poll before that was t-2,
# next poll is t+0 ... t+2 -> picks up at most ~2s after window expiry).
CLEANUP_TICK_SECONDS = 2

# Audit-retention purge interval: once per 24 hours is sufficient.
AUDIT_PURGE_INTERVAL_SECONDS = 86400

# Orphan-attachment sweep: a parked ref not on any row after 7 days is abandoned.
ORPHAN_FILE_MAX_AGE_SECONDS = 7 * 86400
ORPHAN_SWEEP_INTERVAL_SECONDS = 86400

# Retention sweep: per-user age-based deletion of finished posts and completed
# cards. Daily is plenty for a window measured in months.
RETENTION_SWEEP_INTERVAL_SECONDS = 86400

# Rows one tick removes per user per category. The card purge feeds its batch
# into an IN (...), and Postgres caps bind parameters at 65535 - so the first
# sweep of a long-lived account has to be split.
RETENTION_BATCH_SIZE = 2000


async def _process_due_cards() -> None:
    """One tick: find pending cards past their scheduled_at, fire unsaves.

    Split into two transactions:

    1. SELECT due rows + flip them to cleanup_status='running'. Commit so
       the cancel-endpoint sees the new state immediately. After this point,
       any cancel-call returns 410 Gone.

    2. For each card, perform the MM call. Result rolls back to
       'succeeded' / 'failed' / 'pending' (with backoff) per existing rules.
       We do NOT keep the DB session open across the MM call - each card
       gets a fresh transaction so a slow MM doesn't pin a connection.
    """
    settings = get_settings()
    secret = settings.secret_key.get_secret_value()

    # Step 1: pick up due cards, mark them running.
    async with session_scope() as s:
        now = utcnow()
        q = select(Card).where(
            Card.source == CardSource.MATTERMOST,
            Card.cleanup_status == CardCleanupStatus.PENDING,
            Card.cleanup_scheduled_at.isnot(None),
            Card.cleanup_scheduled_at <= now,
        )
        ready = list((await s.execute(q)).scalars().all())
        if not ready:
            return
        ready_ids = [c.id for c in ready]
        for card in ready:
            card.cleanup_status = CardCleanupStatus.RUNNING
            card.updated_at = utcnow()
        # session_scope commits on context exit.

    # Step 2: process each card using the account belonging to that card's user.
    for cid in ready_ids:
        await _process_one_with_account(cid, secret)


async def _process_one_with_account(card_id: uuid.UUID, secret: str) -> None:
    """Resolve the card's owner account and call _process_one, or mark failed."""
    async with session_scope() as s:
        card = await s.get(Card, card_id)
        if card is None or card.cleanup_status != CardCleanupStatus.RUNNING:
            return
        card_user_id = card.user_id
        card_account_id = card.account_id

    async with session_scope() as s:
        acc_q = select(ConnectedAccount).where(
            ConnectedAccount.id == card_account_id,
            ConnectedAccount.user_id == card_user_id,
        )
        account = (await s.execute(acc_q)).scalar_one_or_none()

    if account is None or account.status != AccountStatus.OK:
        async with session_scope() as s:
            card = await s.get(Card, card_id)
            if card is not None and card.cleanup_status == CardCleanupStatus.RUNNING:
                card.cleanup_status = CardCleanupStatus.FAILED
                card.cleanup_last_error = "no MM account"
                card.cleanup_last_attempt_at = utcnow()
                card.updated_at = utcnow()
        log.info("cleanup_tick_no_account", card_id=card_id)
        return

    meta = account.meta or {}
    mm_user_id = meta.get("user_id")
    base_url = mm_api_base_url(account.base_url) if account.base_url else ""
    if not mm_user_id or not base_url:
        log.warning("cleanup_tick_account_meta_invalid", card_id=card_id)
        return
    try:
        validate_base_url_safe(base_url)
    except ValueError:
        log.warning("cleanup_tick_base_url_invalid", card_id=card_id)
        return

    token = crypto.decrypt_token(
        account.token_encrypted,
        secret,
        secret_legacy=get_settings().secret_key_legacy.get_secret_value() or None,
    )
    client = MattermostClient(base_url, token)
    await _process_one(client, card_id, mm_user_id)


async def _process_one(client: MattermostClient, card_id: uuid.UUID, mm_user_id: str) -> None:
    """Fire one unsave; update DB row according to outcome."""
    try:
        post_id = await _resolve_post_id(card_id)
    except _PostIDLookupError:
        # Card disappeared between phase 1 and now (deleted while running).
        # Nothing to do.
        log.warning("cleanup_card_disappeared", card_id=card_id)
        return
    try:
        await client.unsave_post(mm_user_id, post_id)
    except MattermostTokenInvalidError:
        # Mark account as expired; flip card back to pending so the retry-loop
        # picks it up once a fresh token is wired.
        async with session_scope() as s:
            # Re-read the card to resolve its owning account in this session.
            # If the account was unlinked mid-tick the FK cascade also removed
            # the card, so card_for_user is None and there is nothing to mark.
            card_for_user = await s.get(Card, card_id)
            acc_id = card_for_user.account_id if card_for_user is not None else None
            if acc_id:
                await account_service.mark_account_status_by_id(
                    s, acc_id, AccountStatus.EXPIRED, "token invalid"
                )
            card = await s.get(Card, card_id)
            if card is not None and card.cleanup_status == CardCleanupStatus.RUNNING:
                card.cleanup_status = CardCleanupStatus.PENDING
                # Schedule a far-future tick so the 2s loop doesn't hammer
                # while the account is broken; the user-driven reconnect
                # flow re-arms scheduled_at via retry_cleanup or a fresh
                # status-change.
                card.cleanup_scheduled_at = utcnow() + timedelta(minutes=5)
                card.cleanup_last_error = "MattermostTokenInvalidError"
                card.cleanup_last_attempt_at = utcnow()
                card.updated_at = utcnow()
        return
    except (MattermostError, httpx.HTTPError) as e:
        msg = _sanitize_error(e)
        async with session_scope() as s:
            card = await s.get(Card, card_id)
            if card is None or card.cleanup_status != CardCleanupStatus.RUNNING:
                return
            card.cleanup_attempts += 1
            card.cleanup_last_attempt_at = utcnow()
            card.cleanup_last_error = msg
            if card.cleanup_attempts >= 8:
                # Give up. The user can restart via the existing retry-cleanup
                # endpoint.
                card.cleanup_status = CardCleanupStatus.FAILED
                card.cleanup_scheduled_at = None
            else:
                # Back to pending with exponential backoff.
                backoff_min = min(2**card.cleanup_attempts, 240)
                card.cleanup_status = CardCleanupStatus.PENDING
                card.cleanup_scheduled_at = utcnow() + timedelta(minutes=backoff_min)
            card.updated_at = utcnow()
        return

    # Success. Mark card succeeded; clear scheduled_at.
    async with session_scope() as s:
        card = await s.get(Card, card_id)
        if card is None:
            return
        # Even if a parallel retry pushed the card back to pending in the
        # meantime, the unsave succeeded - settle on succeeded.
        card.cleanup_status = CardCleanupStatus.SUCCEEDED
        card.cleanup_last_error = None
        card.cleanup_last_attempt_at = utcnow()
        card.cleanup_scheduled_at = None
        card.updated_at = utcnow()


class _PostIDLookupError(Exception):
    """Raised when a card's source_id can't be resolved (deleted mid-tick)."""


async def _resolve_post_id(card_id: uuid.UUID) -> str:
    """Read the source_id (= MM post ID) for a card, mid-tick."""
    async with session_scope() as s:
        card = await s.get(Card, card_id)
        if card is None:
            raise _PostIDLookupError
        return card.source_id


async def cleanup_loop() -> None:
    """Top-level coroutine, started from sync_runner.lifespan."""
    if get_settings().dry_run:
        log.info("cleanup_loop_disabled_dry_run")
        return
    log.info("cleanup_loop_started", interval=CLEANUP_TICK_SECONDS)
    while True:
        try:
            await _process_due_cards()
        except asyncio.CancelledError:
            raise
        except Exception as e:
            log.exception("cleanup_loop_error", error=_sanitize_error(e))
        # CancelledError from sleep propagates to the caller and stops the loop.
        await asyncio.sleep(CLEANUP_TICK_SECONDS)


# For tests: a one-shot version that processes the due-batch and returns.
async def run_one_tick() -> None:
    await _process_due_cards()


async def audit_purge_loop() -> None:
    """Nightly loop that removes audit_events and sync_logs rows older than
    their retention periods.

    Runs unconditionally - even in dry-run mode - because operational-log
    deletion is a privacy-by-design obligation (GDPR data minimisation), not a
    Mattermost write. In dry-run the purge still fires; the log line informs
    operators that data was removed as required.
    """
    settings = get_settings()
    retention_days = settings.audit_retention_days
    utility_days = settings.audit_utility_retention_days
    sync_log_days = settings.sync_log_retention_days
    log.info(
        "audit_purge_loop_started",
        retention_days=retention_days,
        utility_retention_days=utility_days,
        sync_log_retention_days=sync_log_days,
    )
    while True:
        try:
            async with session_scope() as s:
                deleted = await purge_old_audit_events(s, retention_days, utility_days)
                sync_deleted = await purge_old_sync_logs(s, sync_log_days)
                await s.commit()
            log.info(
                "audit_retention_purged",
                retention_days=retention_days,
                deleted_rows=deleted,
            )
            log.info(
                "sync_log_retention_purged",
                retention_days=sync_log_days,
                deleted_rows=sync_deleted,
            )
        except asyncio.CancelledError:
            raise
        except Exception as e:
            log.exception("audit_purge_loop_error", error=str(e))
        await asyncio.sleep(AUDIT_PURGE_INTERVAL_SECONDS)


# For tests: a one-shot version that runs the audit purge and returns.
async def run_audit_purge_once() -> int:
    """Run a single audit purge tick and return the number of rows deleted."""
    settings = get_settings()
    async with session_scope() as s:
        deleted = await purge_old_audit_events(
            s, settings.audit_retention_days, settings.audit_utility_retention_days
        )
        await s.commit()
    return deleted


# ---------------------------------------------------------------------------
# Orphaned-attachment sweep
# ---------------------------------------------------------------------------


async def run_orphan_file_sweep_once(now: float | None = None) -> int:
    """Delete parked attachment dirs no row references, older than the age cutoff.

    A ref detached in the composer (chip removed, tab closed before the debounced
    draft-save ran) hangs on no row; without this it lingers on the volume forever.
    The referenced set is drawn from every outgoing_posts row across all users, so a
    ref that any draft or scheduled post still holds is safe.

    Returns the number of dirs removed.
    """
    async with session_scope() as s:
        rows = list((await s.execute(select(OutgoingPost.files))).scalars().all())
    referenced: set[str] = {f["ref"] for files in rows for f in (files or []) if f.get("ref")}
    stamp = now if now is not None else time.time()
    return outgoing_files.sweep_orphans(referenced, ORPHAN_FILE_MAX_AGE_SECONDS, stamp)


async def orphan_file_sweep_loop() -> None:
    """Daily loop that reaps abandoned parked attachments."""
    log.info("orphan_file_sweep_loop_started", max_age_seconds=ORPHAN_FILE_MAX_AGE_SECONDS)
    while True:
        try:
            removed = await run_orphan_file_sweep_once()
            log.info("orphan_files_swept", removed=removed)
        except asyncio.CancelledError:
            raise
        except Exception as e:
            log.exception("orphan_file_sweep_loop_error", error=str(e))
        await asyncio.sleep(ORPHAN_SWEEP_INTERVAL_SECONDS)


# ---------------------------------------------------------------------------
# OIDC backchannel-logout jti cleanup
# ---------------------------------------------------------------------------

# Hourly: jti rows are kept for 10 minutes (see oidc_jti_service), so an
# hourly purge is overkill on accuracy but trivially cheap.
JTI_PURGE_INTERVAL_SECONDS = 3600


async def jti_purge_loop() -> None:
    """Periodically delete oidc_logout_jti rows past their retention window.

    Runs unconditionally - even in dry-run - because the table is part of
    the security-protocol surface (replay defense) rather than a
    Mattermost-write path.
    """
    log.info("jti_purge_loop_started", interval=JTI_PURGE_INTERVAL_SECONDS)
    while True:
        try:
            async with session_scope() as s:
                deleted = await purge_old_logout_jtis(s)
                await s.commit()
            log.info("jti_purge_completed", deleted_rows=deleted)
        except asyncio.CancelledError:
            raise
        except Exception as e:
            log.exception("jti_purge_loop_error", error=str(e))
        await asyncio.sleep(JTI_PURGE_INTERVAL_SECONDS)


async def run_jti_purge_once() -> int:
    """One-shot purge for tests; returns the number of rows deleted."""
    async with session_scope() as s:
        deleted = await purge_old_logout_jtis(s)
        await s.commit()
    return deleted


SESSION_PURGE_INTERVAL_SECONDS = 3600


async def session_purge_loop() -> None:
    """Periodically delete oidc_sessions nobody can reach with a cookie any more.

    Runs even in dry-run: the rows hold encrypted Keycloak tokens, and deleting
    them is not a Mattermost write.
    """
    log.info("session_purge_loop_started", interval=SESSION_PURGE_INTERVAL_SECONDS)
    while True:
        try:
            deleted = await run_session_purge_once()
            log.info("session_purge_completed", deleted_rows=deleted)
        except asyncio.CancelledError:
            raise
        except Exception as e:
            log.exception("session_purge_loop_error", error=str(e))
        await asyncio.sleep(SESSION_PURGE_INTERVAL_SECONDS)


async def run_session_purge_once() -> int:
    """One-shot purge for tests; returns the number of rows deleted."""
    async with session_scope() as s:
        deleted = await purge_idle_oidc_sessions(s)
        await s.commit()
    return deleted


# ---------------------------------------------------------------------------
# Retention sweep
# ---------------------------------------------------------------------------


async def _purge_one_user(
    user_id: uuid.UUID, posts_days: int | None, cards_days: int | None, stamp: datetime
) -> dict[str, int]:
    """Apply one user's retention settings and release the freed bytes."""
    removed = {"finished_posts": 0, "completed_cards": 0}
    refs: set[str] = set()
    async with session_scope() as s:
        if posts_days is not None:
            n, r = await retention_service.purge_finished_posts(
                s, user_id, posts_days, stamp, RETENTION_BATCH_SIZE
            )
            removed["finished_posts"] = n
            refs |= r
        if cards_days is not None:
            n, r = await retention_service.purge_completed_cards(
                s, user_id, cards_days, stamp, RETENTION_BATCH_SIZE
            )
            removed["completed_cards"] = n
            refs |= r
        if removed["finished_posts"] or removed["completed_cards"]:
            await audit_service.emit_event(
                s, AuditEventType.RETENTION_PURGED, dict(removed), user_id=user_id
            )
    # Only once the row delete has committed, and through _delete_orphan_refs
    # rather than delete_ref: a live draft can still hold the same ref.
    if refs:
        async with session_scope() as s:
            await outgoing_post_service._delete_orphan_refs(s, refs, user_id)
    return removed


async def run_retention_sweep_once(now: datetime | None = None) -> dict[str, int]:
    """Apply each user's retention settings once. Returns per-category counts.

    Runs even in dry-run: this is privacy-driven deletion, not a Mattermost
    write. Same rule as audit_purge_loop.

    Settings rows are read as they are - never through get_settings_row(),
    which would create one for every user that has none.
    """
    stamp = now if now is not None else utcnow()
    totals = {"finished_posts": 0, "completed_cards": 0}

    async with session_scope() as s:
        rows = list((await s.execute(select(SettingsRow))).scalars().all())
        plans = [
            (r.user_id, r.retention_finished_posts_days, r.retention_completed_cards_days)
            for r in rows
        ]

    for user_id, posts_days, cards_days in plans:
        if posts_days is None and cards_days is None:
            continue
        try:
            removed = await _purge_one_user(user_id, posts_days, cards_days, stamp)
        except asyncio.CancelledError:
            raise
        except Exception as e:
            # Per-user isolation: one broken account must not park the
            # retention obligation for everyone else until the next tick.
            log.exception("retention_sweep_user_failed", user_id=user_id, error=str(e))
            continue
        totals["finished_posts"] += removed["finished_posts"]
        totals["completed_cards"] += removed["completed_cards"]

    return totals


async def retention_sweep_loop() -> None:
    """Daily loop that applies the per-user retention settings."""
    log.info("retention_sweep_loop_started", interval=RETENTION_SWEEP_INTERVAL_SECONDS)
    while True:
        try:
            totals = await run_retention_sweep_once()
            log.info("retention_swept", **totals)
        except asyncio.CancelledError:
            raise
        except Exception as e:
            log.exception("retention_sweep_loop_error", error=str(e))
        await asyncio.sleep(RETENTION_SWEEP_INTERVAL_SECONDS)


__all__ = [
    "AUDIT_PURGE_INTERVAL_SECONDS",
    "CLEANUP_TICK_SECONDS",
    "JTI_PURGE_INTERVAL_SECONDS",
    "ORPHAN_FILE_MAX_AGE_SECONDS",
    "ORPHAN_SWEEP_INTERVAL_SECONDS",
    "RETENTION_BATCH_SIZE",
    "RETENTION_SWEEP_INTERVAL_SECONDS",
    "SESSION_PURGE_INTERVAL_SECONDS",
    "audit_purge_loop",
    "cleanup_loop",
    "jti_purge_loop",
    "orphan_file_sweep_loop",
    "retention_sweep_loop",
    "run_audit_purge_once",
    "run_jti_purge_once",
    "run_one_tick",
    "run_orphan_file_sweep_once",
    "run_retention_sweep_once",
    "run_session_purge_once",
    "session_purge_loop",
]
