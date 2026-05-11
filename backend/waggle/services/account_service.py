"""Account service - read, set, delete with token validation."""

import random
from datetime import timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..crypto import encrypt_token
from ..models import ConnectedAccount, OutgoingPost, User
from ..models.base import utcnow


async def get_account(
    session: AsyncSession, user_id: str, provider: str
) -> ConnectedAccount | None:
    result = await session.execute(
        select(ConnectedAccount).where(
            ConnectedAccount.user_id == user_id,
            ConnectedAccount.provider == provider,
        )
    )
    return result.scalar_one_or_none()


async def get_all_accounts(session: AsyncSession, user_id: str) -> list[ConnectedAccount]:
    result = await session.execute(
        select(ConnectedAccount).where(ConnectedAccount.user_id == user_id)
    )
    return list(result.scalars().all())


async def set_account(
    session: AsyncSession,
    user_id: str,
    provider: str,
    token: str,
    secret_key: str,
    meta: dict[str, Any],
) -> ConnectedAccount:
    existing = await get_account(session, user_id, provider)
    ciphertext = encrypt_token(token, secret_key)
    now = utcnow()
    if existing:
        existing.token_encrypted = ciphertext
        existing.meta = meta
        existing.status = "ok"
        existing.status_detail = None
        existing.last_verified_at = now
        existing.updated_at = now
        await session.flush()
        return existing
    new = ConnectedAccount(
        user_id=user_id,
        provider=provider,
        token_encrypted=ciphertext,
        meta=meta,
        status="ok",
        last_verified_at=now,
    )
    session.add(new)
    await session.flush()
    return new


async def delete_account(session: AsyncSession, user_id: str, provider: str) -> bool:
    existing = await get_account(session, user_id, provider)
    if existing is None:
        return False
    await session.delete(existing)
    await session.flush()
    return True


async def mark_account_status(
    session: AsyncSession,
    user_id: str,
    provider: str,
    status: str,
    detail: str | None = None,
) -> None:
    acc = await get_account(session, user_id, provider)
    if acc is not None:
        acc.status = status
        acc.status_detail = detail
        acc.updated_at = utcnow()
        await session.flush()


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


async def delete_user(session: AsyncSession, user_id: str) -> list[str]:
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
        ConnectedAccount.status == "ok",
    )
    return list((await session.execute(q)).scalars().all())
