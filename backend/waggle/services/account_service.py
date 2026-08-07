"""Account service - read, create, update, delete with token validation.

Multi-server: a user may connect several accounts for the same provider
(one per server-instance, keyed by base_url). Mutations are by account id;
sync-state helpers operate on an account object.
"""

import random
import uuid
from datetime import timedelta
from typing import Any
from urllib.parse import urlsplit

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..crypto import encrypt_token
from ..models import ConnectedAccount, OutgoingPost, User
from ..models.account import AccountProvider, AccountStatus
from ..models.base import utcnow


def effective_label(account: ConnectedAccount) -> str:
    """User-set label, or the base_url host as a fallback."""
    meta = account.meta or {}
    label = meta.get("label")
    if isinstance(label, str) and label.strip():
        return label.strip()
    host = urlsplit(account.base_url or "").netloc
    return host or account.base_url or account.provider


async def get_account_by_id(
    session: AsyncSession, user_id: uuid.UUID, account_id: uuid.UUID
) -> ConnectedAccount | None:
    result = await session.execute(
        select(ConnectedAccount).where(
            ConnectedAccount.id == account_id,
            ConnectedAccount.user_id == user_id,
        )
    )
    return result.scalar_one_or_none()


async def get_accounts_for_provider(
    session: AsyncSession, user_id: uuid.UUID, provider: str
) -> list[ConnectedAccount]:
    result = await session.execute(
        select(ConnectedAccount)
        .where(
            ConnectedAccount.user_id == user_id,
            ConnectedAccount.provider == provider,
        )
        .order_by(ConnectedAccount.created_at)
    )
    return list(result.scalars().all())


async def get_all_accounts(session: AsyncSession, user_id: uuid.UUID) -> list[ConnectedAccount]:
    result = await session.execute(
        select(ConnectedAccount)
        .where(ConnectedAccount.user_id == user_id)
        .order_by(ConnectedAccount.created_at)
    )
    return list(result.scalars().all())


async def create_account(
    session: AsyncSession,
    *,
    user_id: uuid.UUID,
    provider: AccountProvider,
    base_url: str,
    token: str,
    secret_key: str,
    meta: dict[str, Any],
) -> ConnectedAccount:
    """Create a new connected account. The (provider, base_url, user_id)
    unique constraint rejects a duplicate server for the same user."""
    now = utcnow()
    account = ConnectedAccount(
        user_id=user_id,
        provider=provider,
        base_url=base_url,
        token_encrypted=encrypt_token(token, secret_key),
        meta=meta,
        status=AccountStatus.OK,
        last_verified_at=now,
    )
    session.add(account)
    await session.flush()
    return account


async def replace_token(
    session: AsyncSession,
    account: ConnectedAccount,
    token: str,
    secret_key: str,
    meta: dict[str, Any],
) -> ConnectedAccount:
    """Swap the stored token (and refreshed MM identity meta), reset status."""
    now = utcnow()
    account.token_encrypted = encrypt_token(token, secret_key)
    account.meta = meta
    account.status = AccountStatus.OK
    account.status_detail = None
    account.last_verified_at = now
    account.consecutive_sync_failures = 0
    account.updated_at = now
    await session.flush()
    return account


async def set_label(
    session: AsyncSession, account: ConnectedAccount, label: str | None
) -> ConnectedAccount:
    """Set or clear the free-form display label (stored in meta)."""
    meta = dict(account.meta or {})
    if label:
        meta["label"] = label
    else:
        meta.pop("label", None)
    account.meta = meta
    account.updated_at = utcnow()
    await session.flush()
    return account


async def delete_account_by_id(
    session: AsyncSession, user_id: uuid.UUID, account_id: uuid.UUID
) -> tuple[bool, list[str]]:
    """Delete one connected account; return (deleted, outgoing-file refs to purge).

    The account's outgoing_posts cascade away with it, so their parked attachment
    refs are collected first and returned for the caller to purge from disk after
    the commit succeeds - otherwise unlinking an account would leave the (now
    encrypted, but still present) attachment bytes on the volume until the 7-day
    orphan sweep. Mirrors delete_user.
    """
    account = await get_account_by_id(session, user_id, account_id)
    if account is None:
        return False, []
    posts = list(
        (
            await session.execute(
                select(OutgoingPost.files).where(
                    OutgoingPost.account_id == account_id,
                    OutgoingPost.user_id == user_id,
                )
            )
        )
        .scalars()
        .all()
    )
    refs: list[str] = []
    for files in posts:
        for entry in files or []:
            ref = entry.get("ref") if isinstance(entry, dict) else None
            if ref:
                refs.append(ref)
    await session.delete(account)
    await session.flush()
    return True, refs


async def mark_account_status(
    session: AsyncSession,
    account: ConnectedAccount,
    status: AccountStatus,
    detail: str | None = None,
) -> None:
    account.status = status
    account.status_detail = detail
    account.updated_at = utcnow()
    await session.flush()


async def mark_account_status_by_id(
    session: AsyncSession,
    account_id: uuid.UUID,
    status: AccountStatus,
    detail: str | None = None,
) -> None:
    """Mark status by id; a no-op if the account is gone (e.g. unlinked
    mid-tick). Keeps the None-handling in one place so callers stay typed."""
    account = await session.get(ConnectedAccount, account_id)
    if account is None:
        return
    await mark_account_status(session, account, status, detail)


# ---------- Sync-state helpers (per-account sync tick-loop) ----


async def set_next_sync_at(
    session: AsyncSession,
    account: ConnectedAccount,
    interval_seconds: int,
) -> None:
    """Set next_sync_at = utcnow() + interval +/- 30s jitter."""
    jitter = random.uniform(-30, 30)  # noqa: S311 - jitter is not cryptographic
    account.next_sync_at = utcnow() + timedelta(seconds=interval_seconds + jitter)
    account.last_sync_at = utcnow()
    await session.flush()


async def increment_failures(session: AsyncSession, account: ConnectedAccount) -> None:
    account.consecutive_sync_failures += 1
    await session.flush()


async def reset_failures(session: AsyncSession, account: ConnectedAccount) -> None:
    account.consecutive_sync_failures = 0
    await session.flush()


async def delete_user(session: AsyncSession, user_id: uuid.UUID) -> list[str]:
    """Delete a user and all per-user data; return outgoing-file refs to purge.

    Cascades via FK ON DELETE CASCADE on cards, connected_accounts, settings,
    sync_logs, oidc_sessions, and outgoing_posts. audit_events.user_id is set
    to NULL so a system-wide audit trail survives the deletion.

    The caller commits the session and is responsible for purging the
    returned storage refs from disk after the commit succeeds.
    """
    posts = list(
        (await session.execute(select(OutgoingPost.files).where(OutgoingPost.user_id == user_id)))
        .scalars()
        .all()
    )
    refs: list[str] = []
    for files in posts:
        for entry in files or []:
            ref = entry.get("ref") if isinstance(entry, dict) else None
            if ref:
                refs.append(ref)

    user = (await session.execute(select(User).where(User.id == user_id))).scalar_one_or_none()
    if user is None:
        return []
    await session.delete(user)
    await session.flush()
    return refs


async def list_due_accounts(session: AsyncSession) -> list[ConnectedAccount]:
    """Return all accounts where next_sync_at <= now() AND status='ok'.

    Used by the per-account sync tick-loop. NOT user-scoped (it is
    a system query that drives the global scheduler across all tenants).
    """
    q = select(ConnectedAccount).where(
        ConnectedAccount.next_sync_at.is_(None) | (ConnectedAccount.next_sync_at <= utcnow()),
        ConnectedAccount.status == AccountStatus.OK,
    )
    return list((await session.execute(q)).scalars().all())
