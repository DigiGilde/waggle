"""Planned Mattermost statuses: the rules, shared by the API and the runner.

Waggle sets a status and clears it again at its end, unless the user put
something else in its place. Mattermost is not told the end: it would show it.

Everything that changes a server's rows first takes `lock_account`, held until
the transaction ends: the user's clicks and the runner then never work on the
same server at once, not even while one of them waits for Mattermost.
"""

from __future__ import annotations

import asyncio
import uuid
from contextlib import suppress
from datetime import datetime, timedelta

import httpx
import structlog
from sqlalchemy import ColumnElement, and_, delete, func, or_, select
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import get_settings
from ..integrations.mattermost import (
    MattermostClient,
    MattermostEmojiNotFoundError,
    MattermostError,
    MattermostTokenInvalidError,
    MMCustomStatus,
)
from ..mm_errors import PERMANENT_MM_STATUSES
from ..models import ConnectedAccount, PlannedStatus
from ..models.account import AccountStatus
from ..models.base import utcnow
from ..models.planned_status import PlannedStatusState
from . import account_service
from .scheduled_runner import _ClientUnavailableError, build_client_for_account
from .sync_service import _sanitize_error

log = structlog.get_logger(__name__)

BACKOFF_MINUTES = (1, 2, 5, 15)
# How long after its start a status without an end is still worth setting.
OPEN_ENDED_GRACE = timedelta(days=7)
MAX_PER_ACCOUNT = 50
# A request holds a database connection while it waits for Mattermost.
CHECK_SECONDS = 5
REQUEST_SECONDS = 15
LOCK_TIMEOUT = "5s"
_LOCK_NOT_AVAILABLE = "55P03"

# What Mattermost's own app shows for a status without an emoji.
FALLBACK_EMOJI = "speech_balloon"

_STATUSES_DISABLED = 501

MISSED_DETAIL = "Deze status is niet gezet: het lukte niet voordat de periode voorbij was."
OPEN_ENDED_MISSED_DETAIL = (
    "Deze status is niet gezet. Waggle heeft het een week geprobeerd en is gestopt."
)
DISABLED_DETAIL = "Statussen staan uit op deze Mattermost-server."
REFUSED_DETAIL = "Mattermost weigerde deze status."
EMOJI_DETAIL = "Deze emoji bestaat niet op deze Mattermost-server. Kies een andere."
BUSY_DETAIL = "Waggle is nog bezig met deze server. Probeer het zo opnieuw."
OVERLAP_DETAIL = "Deze periode overlapt met een andere geplande status."
RUNNING_DETAIL = "Er loopt dan al een geplande status. Pas die aan, of wis hem eerst."
REPLACED_DETAIL = (
    "Je hebt deze status intussen in Mattermost veranderd. Waggle heeft daarom niets aangepast."
)
STARTED_DETAIL = "Deze status is net aangezet. Je vindt hem nu bij je huidige status."
SLOW_DETAIL = (
    "Er is niets ingesteld, omdat Mattermost te traag reageert."
    " Probeer het zo opnieuw of kies minder servers."
)
UNANSWERED_DETAIL = (
    "Dit is niet gelukt, omdat Mattermost geen goed antwoord geeft. Probeer het zo opnieuw."
)
TOO_MANY_DETAIL = f"Je kunt per server hooguit {MAX_PER_ACCOUNT} statussen plannen."


class StatusConflictError(Exception):
    """The change does not fit what is there. The message is Dutch, for the user."""


def _lock_key(account_id: uuid.UUID) -> ColumnElement[int]:
    return func.hashtextextended(f"planned-status:{account_id}", 0)


async def lock_account(session: AsyncSession, account_id: uuid.UUID) -> None:
    """Raise StatusConflictError when the server stays busy: a caller that waits
    holds a database connection."""
    # An advisory lock, not a row lock: the sync writes to the account row and
    # must not wait for a Mattermost call of ours.
    try:
        await session.execute(select(func.set_config("lock_timeout", LOCK_TIMEOUT, True)))
        await session.execute(select(func.pg_advisory_xact_lock(_lock_key(account_id))))
    except DBAPIError as exc:
        if getattr(exc.orig, "sqlstate", None) != _LOCK_NOT_AVAILABLE:
            raise
        raise StatusConflictError(BUSY_DETAIL) from None


async def list_rows(session: AsyncSession, user_id: uuid.UUID) -> list[PlannedStatus]:
    q = (
        select(PlannedStatus)
        .where(PlannedStatus.user_id == user_id)
        .order_by(PlannedStatus.starts_at, PlannedStatus.id)
        .execution_options(populate_existing=True)
    )
    return list((await session.execute(q)).scalars().all())


async def get_row(
    session: AsyncSession, user_id: uuid.UUID, status_id: uuid.UUID
) -> PlannedStatus | None:
    """Reads past the identity map, so a caller that waited for the lock sees
    what the other side left behind."""
    q = (
        select(PlannedStatus)
        .where(PlannedStatus.id == status_id, PlannedStatus.user_id == user_id)
        .execution_options(populate_existing=True)
    )
    return (await session.execute(q)).scalar_one_or_none()


def client_for(account: ConnectedAccount) -> MattermostClient | None:
    return build_client_for_account(account, get_settings().secret_key.get_secret_value())


def is_running(row: PlannedStatus, live: MMCustomStatus | None) -> bool:
    """Whether what Mattermost shows is this row, and not something the user set since."""
    return row.state is PlannedStatusState.ACTIVE and live == MMCustomStatus(row.emoji, row.text)


async def forget_replaced(session: AsyncSession, row: PlannedStatus) -> None:
    """Drop an active row that Mattermost no longer shows.

    Skipped while something else works on the server or has changed the row
    since: what the caller read may then be out of date.
    """
    if not await session.scalar(select(func.pg_try_advisory_xact_lock(_lock_key(row.account_id)))):
        return
    await session.execute(
        delete(PlannedStatus).where(
            PlannedStatus.id == row.id,
            PlannedStatus.state == PlannedStatusState.ACTIVE,
            PlannedStatus.updated_at == row.updated_at,
        )
    )


def periods_clash(
    start: datetime, end: datetime | None, other_start: datetime, other_end: datetime | None
) -> bool:
    """Whether one status would cut the other short.

    A status without an end is meant to last until the next one, so a later
    start does not clash with it. Starting inside a period with an end does:
    nothing would bring that one back afterwards.
    """
    if start == other_start:
        return True
    first_end, second_start = (end, other_start) if start < other_start else (other_end, start)
    return first_end is not None and second_start < first_end


async def assert_room(
    session: AsyncSession,
    account: ConnectedAccount,
    start: datetime,
    end: datetime | None,
    *,
    exclude: uuid.UUID | None = None,
) -> None:
    """Raise StatusConflictError when the period does not fit. Call it under the lock."""
    rows = [
        r
        for r in await list_rows(session, account.user_id)
        if r.account_id == account.id and r.id != exclude
    ]
    # Failed ones count too, or refused statuses could pile up without end.
    if len(rows) >= MAX_PER_ACCOUNT:
        raise StatusConflictError(TOO_MANY_DETAIL)
    for row in rows:
        if row.state is PlannedStatusState.FAILED:
            continue
        if not periods_clash(start, end, row.starts_at, row.ends_at):
            continue
        if row.state is PlannedStatusState.SCHEDULED:
            raise StatusConflictError(OVERLAP_DETAIL)
        if await _still_running(account, row):
            raise StatusConflictError(RUNNING_DETAIL)
        await session.delete(row)


async def _still_running(account: ConnectedAccount, row: PlannedStatus) -> bool:
    """Without an answer from Mattermost: assume it is."""
    try:
        client = client_for(account)
        async with asyncio.timeout(CHECK_SECONDS):
            return client is None or is_running(row, await client.get_custom_status())
    except (MattermostError, httpx.HTTPError, _ClientUnavailableError, TimeoutError):
        return True


async def put_status(client: MattermostClient, emoji: str, text: str) -> None:
    """Set a status. An answer that got lost on the way back is no failure."""
    try:
        await client.set_custom_status(emoji, text)
    except (MattermostError, httpx.HTTPError) as exc:
        if isinstance(exc, MattermostTokenInvalidError) or permanent_detail(exc) is not None:
            raise
        with suppress(MattermostError, httpx.HTTPError, TimeoutError):
            async with asyncio.timeout(CHECK_SECONDS):
                if await client.get_custom_status() == MMCustomStatus(emoji, text):
                    return
        raise


async def take_back(session: AsyncSession, account: ConnectedAccount, row: PlannedStatus) -> bool:
    """Clear a `row` that reached Mattermost without us knowing, before it is given up.

    An answer that never came, or a crash before the commit, leaves the row
    scheduled while its status shows. One try: the caller goes on either way.
    """
    if row.state is not PlannedStatusState.SCHEDULED or row.starts_at > utcnow():
        return False
    if get_settings().dry_run:
        return False
    mine = MMCustomStatus(row.emoji, row.text)
    others = await list_rows(session, account.user_id)
    if any(r.account_id == account.id and is_running(r, mine) for r in others):
        return False
    try:
        client = client_for(account)
        if client is None or await client.get_custom_status() != mine:
            return False
        await client.clear_custom_status()
    except (MattermostError, httpx.HTTPError, _ClientUnavailableError) as exc:
        log.warning(
            "planned_status_take_back_failed",
            planned_status_id=row.id,
            error=_sanitize_error(exc),
        )
        return False
    return True


async def apply(session: AsyncSession, account: ConnectedAccount, row: PlannedStatus) -> None:
    """Set `row` in Mattermost now and settle the row by what came back.

    Safe to repeat: setting the same status twice changes nothing.
    """
    try:
        client = client_for(account)
        if client is None:
            return
        try:
            await put_status(client, row.emoji, row.text)
        except MattermostEmojiNotFoundError:
            if not row.text:
                raise
            # An emoji removed since, or one this server is too old for. The
            # text is the message, so that still goes out.
            row.emoji = FALLBACK_EMOJI
            await put_status(client, row.emoji, row.text)
    except MattermostTokenInvalidError:
        # Stays scheduled: the runner picks it up once the server is linked again.
        await account_service.mark_account_status(
            session, account, AccountStatus.EXPIRED, "token invalid"
        )
        return
    except (MattermostError, httpx.HTTPError, _ClientUnavailableError) as exc:
        detail = permanent_detail(exc)
        log.warning(
            "planned_status_failed",
            planned_status_id=row.id,
            permanent=detail is not None,
            error=_sanitize_error(exc),
        )
        if detail is not None:
            fail(row, detail)
            return
        _back_off(row)
        return
    row.state = PlannedStatusState.ACTIVE
    row.attempts = 0
    row.next_attempt_at = None
    # There is one status per server, so this one replaced whatever ran. One
    # without an end that still waits for a retry was to last until this start.
    await session.execute(
        delete(PlannedStatus).where(
            PlannedStatus.account_id == account.id,
            PlannedStatus.id != row.id,
            or_(
                PlannedStatus.state == PlannedStatusState.ACTIVE,
                and_(
                    PlannedStatus.state == PlannedStatusState.SCHEDULED,
                    PlannedStatus.starts_at < row.starts_at,
                    PlannedStatus.ends_at.is_(None),
                ),
            ),
        )
    )
    log.info("planned_status_set", planned_status_id=row.id)


def _back_off(row: PlannedStatus) -> None:
    backoff = BACKOFF_MINUTES[min(row.attempts, len(BACKOFF_MINUTES) - 1)]
    row.attempts += 1
    row.next_attempt_at = utcnow() + timedelta(minutes=backoff)


async def end(session: AsyncSession, account: ConnectedAccount, row: PlannedStatus) -> None:
    """Clear `row` in Mattermost, unless the user set something else since.

    The row stays until that worked. Safe to repeat.
    """
    try:
        client = client_for(account)
        if client is None:
            return
        if is_running(row, await client.get_custom_status()):
            await client.clear_custom_status()
    except MattermostTokenInvalidError:
        await account_service.mark_account_status(
            session, account, AccountStatus.EXPIRED, "token invalid"
        )
        return
    except (MattermostError, httpx.HTTPError, _ClientUnavailableError) as exc:
        permanent = permanent_detail(exc) is not None
        log.warning(
            "planned_status_end_failed",
            planned_status_id=row.id,
            permanent=permanent,
            error=_sanitize_error(exc),
        )
        if not permanent:
            _back_off(row)
            return
    await session.delete(row)


def permanent_detail(exc: Exception) -> str | None:
    if isinstance(exc, MattermostEmojiNotFoundError):
        return EMOJI_DETAIL
    status = getattr(exc, "status_code", None)
    if status == _STATUSES_DISABLED:
        return DISABLED_DETAIL
    return REFUSED_DETAIL if status in PERMANENT_MM_STATUSES else None


def fail(row: PlannedStatus, detail: str) -> None:
    row.state = PlannedStatusState.FAILED
    row.failure_detail = detail
    row.next_attempt_at = None


async def settle_due(session: AsyncSession, account_id: uuid.UUID) -> None:
    """Bring one server up to date: clear what ended, set what is due."""
    await lock_account(session, account_id)
    now = utcnow()
    account = await session.get(ConnectedAccount, account_id)
    if account is None:
        return
    ended = select(PlannedStatus).where(
        PlannedStatus.account_id == account_id,
        PlannedStatus.state == PlannedStatusState.ACTIVE,
        PlannedStatus.ends_at <= now,
    )
    for old in (await session.execute(ended)).scalars().all():
        if old.next_attempt_at is None or old.next_attempt_at <= now:
            await end(session, account, old)
    q = (
        select(PlannedStatus)
        .where(
            PlannedStatus.account_id == account_id,
            PlannedStatus.state == PlannedStatusState.SCHEDULED,
            PlannedStatus.starts_at <= now,
        )
        .order_by(PlannedStatus.starts_at)
    )
    started = list((await session.execute(q)).scalars())
    if not started:
        return
    # Several can have started during downtime. Only the last one still counts,
    # also when it is over itself: an earlier one was to last until its start.
    *earlier, row = started
    for old in earlier:
        shown = await take_back(session, account, old)
        if not shown and old.ends_at is not None and old.ends_at <= now:
            fail(old, MISSED_DETAIL)
        else:
            await session.delete(old)
    if row.ends_at is not None and row.ends_at <= now:
        if await take_back(session, account, row):
            await session.delete(row)
        else:
            fail(row, MISSED_DETAIL)
        return
    if row.ends_at is None and row.starts_at + OPEN_ENDED_GRACE <= now:
        fail(row, OPEN_ENDED_MISSED_DETAIL)
        return
    if row.next_attempt_at is not None and row.next_attempt_at > now:
        return
    await apply(session, account, row)


__all__ = [
    "FALLBACK_EMOJI",
    "MAX_PER_ACCOUNT",
    "REQUEST_SECONDS",
    "SLOW_DETAIL",
    "UNANSWERED_DETAIL",
    "StatusConflictError",
    "apply",
    "assert_room",
    "client_for",
    "end",
    "forget_replaced",
    "get_row",
    "is_running",
    "list_rows",
    "lock_account",
    "periods_clash",
    "permanent_detail",
    "put_status",
    "settle_due",
    "take_back",
]
