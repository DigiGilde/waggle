"""DB-backed replay-protection for OIDC backchannel logout tokens.

Each Keycloak logout token has a unique `jti` (JWT-ID). Per the spec
(OpenID Connect Back-Channel Logout 1.0 section 2.6), the RP must reject
duplicates. Persisting the seen-jti's to the database means the
protection survives process restarts and works across multi-pod deploys
without shared in-memory state.

Backed by the `oidc_logout_jtis` table; rows are pruned by
`purge_old_logout_jtis()` from the cleanup runner.
"""

from datetime import timedelta
from typing import cast

from sqlalchemy import CursorResult, delete
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from ..models import OidcLogoutJti
from ..models.base import utcnow

# Keep jti's around well past the logout-token's own iat-window (120s) so
# replays of an unexpired token are still detected after a brief crash.
JTI_RETENTION_SECONDS = 600  # 10 minutes


async def check_and_store_jti(session: AsyncSession, jti: str) -> bool:
    """Return True if this jti is new (recorded), False if already seen.

    Implementation: optimistic INSERT on the primary-key column. On
    IntegrityError (PK conflict) we know it was a replay; we roll back
    the session so the caller can continue. Safe because this function is
    called BEFORE any other session writes in backchannel_logout - if a
    future caller reorders this, replay-rejection would undo prior work.
    """
    session.add(OidcLogoutJti(jti=jti, processed_at=utcnow()))
    try:
        await session.flush()
    except IntegrityError:
        await session.rollback()
        return False
    return True


async def jti_already_seen(session: AsyncSession, jti: str) -> bool:
    """True when this jti was already processed. Read-only on purpose.

    Used before signature verification, so it must not record anything: storing
    an unverified jti would let a caller pre-burn the id of a logout token the
    provider has yet to send.
    """
    return await session.get(OidcLogoutJti, jti) is not None


async def purge_old_logout_jtis(session: AsyncSession) -> int:
    """Delete jti-rows older than JTI_RETENTION_SECONDS, return count removed."""
    cutoff = utcnow() - timedelta(seconds=JTI_RETENTION_SECONDS)
    result = cast(
        CursorResult,
        await session.execute(delete(OidcLogoutJti).where(OidcLogoutJti.processed_at < cutoff)),
    )
    return result.rowcount or 0
