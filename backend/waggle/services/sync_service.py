"""Sync services - Mattermost + cleanup retry."""

from __future__ import annotations

import re
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any, cast

import httpx
import structlog
from sqlalchemy import CursorResult, delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import get_settings
from ..crypto import decrypt_token
from ..integrations import (
    MattermostClient,
    MattermostTokenInvalidError,
)
from ..integrations.mattermost import MattermostError, MMChannel, MMPost
from ..models import Card, ConnectedAccount, SyncLog
from ..models.account import AccountProvider, AccountStatus
from ..models.base import utcnow
from ..models.card import CardCleanupStatus, CardSource, CardTrack
from ..models.sync_log import SyncJobType, SyncProvider, SyncStatus
from ..security import mm_api_base_url, validate_base_url_safe
from . import account_service

log = structlog.get_logger(__name__)


async def purge_old_sync_logs(session: AsyncSession, retention_days: int) -> int:
    """Delete sync_logs rows older than retention_days; return the count.

    No content in these rows, but unbounded they are still an activity trail.
    Caller commits."""
    cutoff = utcnow() - timedelta(days=retention_days)
    result = cast(
        CursorResult,
        await session.execute(delete(SyncLog).where(SyncLog.started_at < cutoff)),
    )
    return result.rowcount or 0


@dataclass
class SyncResult:
    provider: str
    imported: int = 0
    updated: int = 0
    auto_completed: int = 0
    cleanup_succeeded: int = 0
    cleanup_failed: int = 0
    errors: list[str] = field(default_factory=list)


# Allowlist-shaped sanitizer: emit only the exception class name plus a curated
# suffix when we can recognize the shape. Everything else is dropped. Motivation:
# these error strings can end up in `card.cleanup_last_error` which is surfaced
# in the API response, so we can't trust that arbitrary `str(err)` is safe -
# e.g. an upstream HTTP response body could leak content. The previous blacklist
# (drop if contains "http"/"token"/IP patterns) was fragile because MM response
# bodies often contain none of those markers.
_MATTERMOST_ERROR_SHAPE = re.compile(r"^[a-z_]+ failed: HTTP \d{3}$")


def _sanitize_error(err: Exception) -> str:
    """Reduce an exception to a storable string using an allowlist.

    Returns a safe-to-surface string: either the class name alone, or the
    class name combined with a status-coded shape we explicitly allow.
    """
    cls = type(err).__name__
    detail = str(err)
    # MattermostError: allow the curated "<op> failed: HTTP <status>" shape we
    # emit ourselves in integrations/mattermost.py. Anything else (e.g. a
    # legacy call-site that embeds raw response text) is dropped to the class
    # name only.
    if isinstance(err, MattermostError):
        if _MATTERMOST_ERROR_SHAPE.match(detail):
            return detail
        return cls
    # httpx.HTTPError and friends expose .response.status_code; if present we
    # surface "<ClassName>: HTTP <status>" so ops can distinguish 5xx vs 4xx
    # without leaking URLs or bodies.
    status = getattr(getattr(err, "response", None), "status_code", None)
    if isinstance(status, int):
        return f"{cls}: HTTP {status}"
    return cls


async def _begin_log(
    session: AsyncSession, provider: SyncProvider, job_type: SyncJobType, *, user_id: uuid.UUID
) -> SyncLog:
    entry = SyncLog(
        provider=provider, job_type=job_type, status=SyncStatus.SUCCESS, user_id=user_id
    )
    session.add(entry)
    await session.flush()
    return entry


async def _end_log(
    session: AsyncSession,
    entry: SyncLog,
    *,
    status: SyncStatus = SyncStatus.SUCCESS,
    imported: int = 0,
    updated: int = 0,
    error: str | None = None,
) -> None:
    entry.status = status
    entry.items_imported = imported
    entry.items_updated = updated
    entry.finished_at = utcnow()
    entry.error_message = error
    await session.flush()


def _mm_card_source_data(
    post: MMPost,
    channel: MMChannel,
    team_name: str,
    author_username: str,
    author_display_name: str,
    permalink: str,
    author_avatar_version: int = 0,
) -> dict[str, Any]:
    posted_at_iso = datetime.fromtimestamp(post.create_at_ms / 1000, tz=UTC).isoformat()
    attachments = [
        {
            "id": f.id,
            "name": f.name,
            "mime_type": f.mime_type,
            "width": f.width,
            "height": f.height,
            "size": f.size,
            "kind": f.kind,
        }
        for f in post.files
    ]
    return {
        "post_id": post.id,
        "channel_id": channel.id,
        "channel_name": channel.name,
        "channel_display_name": channel.display_name,
        "channel_type": channel.type,
        "team_name": team_name,
        "permalink": permalink,
        "author_id": post.user_id,
        "author_username": author_username,
        "author_display_name": author_display_name,
        # MM avatar version (last_picture_update ms). Used as `?v=` cache-bust
        # on the avatar proxy. Absent on cards synced before this field; the
        # frontend treats a missing value as no version (still a valid URL).
        "author_avatar_version": author_avatar_version,
        "message": post.message,
        "posted_at": posted_at_iso,
        "thread_root_id": post.root_id,
        # Number of thread replies; drives the UI's "show thread" affordance.
        # 0 (or the field missing) means no thread. Populated on import;
        # cards synced before this field existed get it on next resync.
        "reply_count": post.reply_count,
        # Last-edit timestamp (ms) copied from MM. Used to detect edits during
        # subsequent sync cycles so we can refresh cached message content.
        "update_at_ms": post.update_at_ms,
        "attachments": attachments,
    }


async def sync_mattermost(
    session: AsyncSession, account: ConnectedAccount, secret_key: str
) -> SyncResult:
    result = SyncResult(provider="mattermost")
    # user_id from the account row (the Waggle user who owns this connection).
    waggle_user_id = account.user_id
    meta = account.meta or {}
    mm_user_id = meta.get("user_id")
    base_url = mm_api_base_url(account.base_url) if account.base_url else ""
    if not mm_user_id or not base_url:
        result.errors.append("account missing user_id/base_url")
        return result

    try:
        validate_base_url_safe(base_url)
    except ValueError:
        log.warning("mm_sync_base_url_invalid", account_id=account.id)
        result.errors.append("base_url invalid")
        return result

    token = decrypt_token(
        account.token_encrypted,
        secret_key,
        secret_legacy=get_settings().secret_key_legacy.get_secret_value() or None,
    )
    client = MattermostClient(base_url, token)

    log_entry = await _begin_log(
        session, SyncProvider.MATTERMOST, SyncJobType.SYNC_POLL, user_id=waggle_user_id
    )

    try:
        flagged_ids = await client.list_flagged_post_ids(mm_user_id)
    except MattermostTokenInvalidError:
        await account_service.mark_account_status(
            session, account, AccountStatus.EXPIRED, "token invalid"
        )
        await _end_log(session, log_entry, status=SyncStatus.ERROR, error="token invalid")
        result.errors.append("token invalid")
        return result
    except Exception as e:  # noqa: BLE001 - sync failure must surface as result error, not crash
        msg = _sanitize_error(e)
        await _end_log(session, log_entry, status=SyncStatus.ERROR, error=msg)
        result.errors.append(msg)
        return result

    flagged_set = set(flagged_ids)

    # Fetch existing MM cards for THIS account only. Scoping by account_id
    # keeps servers isolated: server A's sync must not see server B's cards
    # as "existing" and wrongly auto-complete them when they fall out of
    # A's flagged set.
    q = select(Card).where(Card.account_id == account.id, Card.source == CardSource.MATTERMOST)
    existing_cards = {c.source_id: c for c in (await session.execute(q)).scalars().all()}

    # Bulk-fetch every flagged post in a single call: new imports plus the
    # overlap with existing cards (latter is used to detect edits via
    # update_at - see the refresh loop below). One extra bulk call per sync
    # cycle is acceptable; MM's /posts/ids happily swallows IDs we already
    # know about.
    new_ids = [pid for pid in flagged_ids if pid not in existing_cards]
    refresh_candidate_ids = [
        pid
        for pid in flagged_ids
        if pid in existing_cards and existing_cards[pid].completed_at is None
    ]
    fetch_ids = new_ids + refresh_candidate_ids

    posts_by_id: dict[str, MMPost] = {}
    if fetch_ids:
        try:
            posts_by_id = await client.get_posts_bulk(fetch_ids)
        except (MattermostError, httpx.HTTPError) as e:
            msg = _sanitize_error(e)
            result.errors.append(msg)
            log.warning("mm_bulk_fetch_failed", error=msg)

    # Determine max position in inbox for this user.
    max_pos_q = (
        select(Card.position)
        .where(
            Card.user_id == waggle_user_id,
            Card.source == CardSource.MATTERMOST,
            Card.track == CardTrack.INBOX,
        )
        .order_by(Card.position.desc())
        .limit(1)
    )
    max_pos = (await session.execute(max_pos_q)).scalar_one_or_none() or 0

    # Sort new posts by timestamp ASC so the newest post gets the highest
    # position (max_pos += 100 iteratively). Display DESC then shows newest
    # on top and manual drag-drop remains respected.
    new_posts_sorted = sorted(
        (posts_by_id[p] for p in new_ids if p in posts_by_id),
        key=lambda p: p.create_at_ms,
    )

    for post in new_posts_sorted:
        post_id = post.id
        try:
            channel = await client.get_channel(post.channel_id)
            team_name = await client.get_team_name(channel.team_id)
            # DM/GM channels have no team; fall back to the user's default team.
            if not team_name:
                team_name = await client.get_my_first_team_name()
            author = await client.get_user_short(post.user_id)
        except Exception as e:  # noqa: BLE001 - one bad post must not stop the import loop
            msg = _sanitize_error(e)
            result.errors.append(msg)
            log.warning("mm_metadata_fetch_failed", post=post_id, error=msg)
            continue
        permalink = client.build_permalink(team_name, post_id)
        max_pos += 100
        card = Card(
            user_id=waggle_user_id,
            account_id=account.id,
            source=CardSource.MATTERMOST,
            source_id=post_id,
            track=CardTrack.INBOX,
            position=max_pos,
            source_data=_mm_card_source_data(
                post,
                channel,
                team_name,
                author.username,
                author.display_name,
                permalink,
                author.last_picture_update,
            ),
        )
        session.add(card)
        result.imported += 1

    # Refresh cached message content for existing cards whose MM post was
    # edited since last sync. Compares post.update_at vs the stored
    # source_data.update_at_ms. Missing stored value = legacy card imported
    # before this field existed; treat as outdated so the next sync pulls
    # fresh content once (subsequent syncs become no-ops again).
    for pid in refresh_candidate_ids:
        post = posts_by_id.get(pid)
        if post is None:
            continue
        card = existing_cards[pid]
        stored = (card.source_data or {}).get("update_at_ms")
        if not isinstance(stored, int):
            stored = 0
        if post.update_at_ms <= stored:
            continue
        try:
            channel = await client.get_channel(post.channel_id)
            team_name = await client.get_team_name(channel.team_id)
            if not team_name:
                team_name = await client.get_my_first_team_name()
            author = await client.get_user_short(post.user_id)
        except Exception as e:  # noqa: BLE001 - one bad refresh must not stop the loop
            msg = _sanitize_error(e)
            result.errors.append(msg)
            log.warning("mm_refresh_metadata_failed", post=pid, error=msg)
            continue
        permalink = client.build_permalink(team_name, pid)
        card.source_data = _mm_card_source_data(
            post,
            channel,
            team_name,
            author.username,
            author.display_name,
            permalink,
            author.last_picture_update,
        )
        card.updated_at = utcnow()
        result.updated += 1

    # Auto-complete when a card drops out of flagged_set. Differentiate
    # "unsaved externally" from "post deleted in MM" by probing GET /posts/{id}
    # - that shapes the UI message ("verwijderd in Mattermost" vs "ge-unsaved").
    token_invalid = False
    for pid, card in existing_cards.items():
        if card.completed_at is not None:
            continue
        if pid in flagged_set:
            continue
        # Race-guard #1: Waggle itself recently queued an unsave -> skip.
        # Race-guard #2: if Waggle's cleanup flow already touched this card
        # (succeeded/failed/pending) and the user consciously dragged it out
        # of done back to in_progress, respect that choice. Only cards whose
        # cleanup has never been engaged qualify for auto-done.
        if card.cleanup_status != CardCleanupStatus.NOT_APPLICABLE:
            continue
        try:
            post_is_present = await client.post_exists(pid)
        except MattermostTokenInvalidError:
            # Token died mid-sync. Stop probing, flag the account, don't
            # auto-complete anything further this cycle.
            token_invalid = True
            break
        except Exception as e:  # noqa: BLE001 - degrade to default auto-complete behaviour
            # If we can't tell (network flake, 5xx), default to the pre-B4
            # behaviour so users still get auto-complete. The less-specific
            # reason is harmless - the UI just shows the generic "unsaved"
            # message instead of "deleted".
            msg = _sanitize_error(e)
            log.warning("mm_post_exists_check_failed", post=pid, error=msg)
            post_is_present = True
        from ..models.base import utcnow as _utcnow

        card.completed_at = _utcnow()
        card.bubble_up_at = None
        # cleanup_status stays not_applicable - we're not initiating an unsave
        # because either the preference is already gone or the post itself is.
        data = dict(card.source_data or {})
        data["auto_done_reason"] = "externally_unsaved" if post_is_present else "externally_deleted"
        card.source_data = data
        card.updated_at = utcnow()
        result.auto_completed += 1

    if token_invalid:
        await account_service.mark_account_status(
            session, account, AccountStatus.EXPIRED, "token invalid"
        )
        await _end_log(session, log_entry, status=SyncStatus.ERROR, error="token invalid")
        result.errors.append("token invalid")
        return result

    # Mark account as recently-verified.
    account.last_verified_at = utcnow()
    account.status = AccountStatus.OK
    account.status_detail = None

    await _end_log(
        session,
        log_entry,
        imported=result.imported,
        updated=result.auto_completed + result.updated,
    )
    return result


async def retry_cleanup(
    session: AsyncSession, account: ConnectedAccount | None, secret_key: str
) -> SyncResult:
    """Walk cards with cleanup_status in (pending, failed) and attempt unsave."""
    result = SyncResult(provider="mattermost")
    if account is None or account.status != AccountStatus.OK:
        return result

    waggle_user_id = account.user_id
    meta = account.meta or {}
    mm_user_id = meta.get("user_id")
    base_url = mm_api_base_url(account.base_url) if account.base_url else ""
    if not mm_user_id or not base_url:
        return result

    try:
        validate_base_url_safe(base_url)
    except ValueError:
        log.warning("mm_cleanup_base_url_invalid", account_id=account.id)
        return result

    token = decrypt_token(
        account.token_encrypted,
        secret_key,
        secret_legacy=get_settings().secret_key_legacy.get_secret_value() or None,
    )
    client = MattermostClient(base_url, token)

    log_entry = await _begin_log(
        session, SyncProvider.MATTERMOST, SyncJobType.UNSAVE_RETRY, user_id=waggle_user_id
    )

    now = utcnow()
    q = select(Card).where(
        Card.account_id == account.id,
        Card.source == CardSource.MATTERMOST,
        Card.track == CardTrack.INBOX,
        Card.completed_at.isnot(None),
        Card.cleanup_status.in_([CardCleanupStatus.PENDING, CardCleanupStatus.FAILED]),
        Card.cleanup_attempts < 8,
    )
    candidates = list((await session.execute(q)).scalars().all())

    # New (issue #25): skip cards still inside the 10s undo-window. The
    # cleanup_runner tick-loop owns the pending->running transition; this
    # legacy retry path stays focused on long-tail failures.
    def _inside_undo_window(c: Card) -> bool:
        return (
            c.cleanup_status == CardCleanupStatus.PENDING
            and c.cleanup_scheduled_at is not None
            and c.cleanup_scheduled_at > now
        )

    candidates = [c for c in candidates if not _inside_undo_window(c)]

    processed = 0
    for card in candidates:
        # Exponential backoff: 2^attempts min, cap 240 min.
        if card.cleanup_last_attempt_at is not None:
            backoff_min = min(2**card.cleanup_attempts, 240)
            if card.cleanup_last_attempt_at + timedelta(minutes=backoff_min) > now:
                continue
        try:
            await client.unsave_post(mm_user_id, card.source_id)
        except MattermostTokenInvalidError:
            await account_service.mark_account_status(
                session, account, AccountStatus.EXPIRED, "token invalid"
            )
            await _end_log(
                session,
                log_entry,
                status=SyncStatus.ERROR,
                error="token invalid",
                updated=processed,
            )
            return result
        except Exception as e:  # noqa: BLE001 - one bad card must not stop the cleanup loop
            msg = _sanitize_error(e)
            card.cleanup_attempts += 1
            card.cleanup_last_attempt_at = utcnow()
            card.cleanup_last_error = msg
            if card.cleanup_attempts >= 8:
                card.cleanup_status = CardCleanupStatus.FAILED
            result.cleanup_failed += 1
            continue
        else:
            card.cleanup_status = CardCleanupStatus.SUCCEEDED
            card.cleanup_last_attempt_at = utcnow()
            card.cleanup_last_error = None
            result.cleanup_succeeded += 1
            processed += 1

    await _end_log(session, log_entry, updated=result.cleanup_succeeded + result.cleanup_failed)
    return result


async def run_sync(
    session: AsyncSession, account: ConnectedAccount, secret_key: str
) -> list[SyncResult]:
    """Run MM sync + cleanup for a single account.

    Used by the per-account tick-loop. Calls sync_mattermost then
    retry_cleanup, commits, returns both results.
    """
    results: list[SyncResult] = []
    if account.status == AccountStatus.OK:
        results.append(await sync_mattermost(session, account, secret_key))
        results.append(await retry_cleanup(session, account, secret_key))
    await session.commit()
    return results


async def run_full_cycle(session: AsyncSession, secret_key: str) -> list[SyncResult]:
    """Run MM sync + cleanup for all accounts.

    Iterates all ConnectedAccount rows. The per-account tick-loop is the
    preferred entry point; this function stays for callers that have not
    been migrated yet.
    """
    results: list[SyncResult] = []
    mm_q = select(ConnectedAccount).where(ConnectedAccount.provider == AccountProvider.MATTERMOST)
    accounts = list((await session.execute(mm_q)).scalars().all())

    for account in accounts:
        if account.status == AccountStatus.OK:
            results.append(await sync_mattermost(session, account, secret_key))
            results.append(await retry_cleanup(session, account, secret_key))

    await session.commit()
    return results


async def run_provider_sync(
    session: AsyncSession, user_id: uuid.UUID, provider: str, secret_key: str
) -> SyncResult:
    """Manual sync of every connected server for a user+provider.

    One expired/error server does not block the healthy ones; each is
    synced independently and its outcome merged into the aggregate result.
    """
    agg = SyncResult(provider=provider)
    if provider != SyncProvider.MATTERMOST:
        agg.errors.append("unsupported provider")
        return agg
    q = (
        select(ConnectedAccount)
        .where(
            ConnectedAccount.user_id == user_id,
            ConnectedAccount.provider == AccountProvider.MATTERMOST,
        )
        .order_by(ConnectedAccount.created_at)
    )
    accounts = list((await session.execute(q)).scalars().all())
    if not accounts:
        agg.errors.append("no account or expired")
        return agg
    for account in accounts:
        if account.status != AccountStatus.OK:
            continue
        res = await sync_mattermost(session, account, secret_key)
        agg.imported += res.imported
        agg.updated += res.updated
        agg.auto_completed += res.auto_completed
        agg.cleanup_succeeded += res.cleanup_succeeded
        agg.cleanup_failed += res.cleanup_failed
        agg.errors.extend(res.errors)
    await session.commit()
    return agg
