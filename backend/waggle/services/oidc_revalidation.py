"""Pull-based revalidation of a live session against Keycloak.

Keycloak announces an explicit sign-out over back-channel logout, but stays
silent when an admin disables or deletes a user. The session cookie slides, so
without this the account would keep working until that cookie went idle. Here
the stored refresh token is presented to the token endpoint at most once per
interval per session, on the request path. `invalid_grant` is Keycloak's answer
for a disabled or deleted user, a revoked session and an expired offline
session alike, and it ends the Waggle session.

The state below is per process, like the last-seen tracker and the jti cache: a
second replica asks Keycloak on its own schedule, which costs one call per
interval per replica and never changes the answer.
"""

from __future__ import annotations

import asyncio
import enum
import logging
import time
from dataclasses import dataclass

import httpx
from cryptography.fernet import InvalidToken
from sqlalchemy import delete

from ..config import Settings
from ..crypto import decrypt_oidc_token
from ..models import OidcSession
from ..security_events import log_security_event

logger = logging.getLogger(__name__)

# Keycloak must answer within this or the attempt counts as unreachable. Spent
# on the request that triggers it, hence well under the shared client's 10s.
_REFRESH_TIMEOUT_SECONDS = 5.0
# While Keycloak is failing, do not attempt more often than this. Without it an
# outage costs every request its full timeout, serialized behind the lock.
_RETRY_INTERVAL_SECONDS = 15.0
_MAX_TRACKED_SESSIONS = 4096


class SessionRevokedError(Exception):
    """Keycloak refused the refresh token: this session is over."""


class ProviderUnreachableError(Exception):
    """Keycloak could not be asked and the grace window has run out."""


class _Outcome(enum.Enum):
    OK = "ok"
    # Nothing to ask with (no refresh token stored, or it will not decrypt).
    SKIP = "skip"
    REVOKED = "revoked"
    UNREACHABLE = "unreachable"


@dataclass
class _SessionState:
    lock: asyncio.Lock
    last_ok: float | None = None
    last_attempt: float | None = None
    failing_since: float | None = None
    revoked: bool = False

    def fresh(self, now: float, interval: int) -> bool:
        if self.failing_since is not None or self.last_ok is None:
            return False
        return now - self.last_ok < interval


_states: dict[str, _SessionState] = {}


def reset_revalidation_state() -> None:
    """Drop every tracked session. For tests and for `waggle` CLI entry points."""
    _states.clear()


def _state_for(sid: str) -> _SessionState:
    state = _states.get(sid)
    if state is not None:
        return state
    if len(_states) >= _MAX_TRACKED_SESSIONS:
        # Bound the dict. Dropping a live entry costs one extra call to
        # Keycloak; the answer is always re-derived, never assumed.
        _states.clear()
    state = _SessionState(lock=asyncio.Lock())
    _states[sid] = state
    return state


def _configured(settings: Settings) -> bool:
    return bool(settings.oidc_issuer and settings.oidc_client_secret.get_secret_value())


async def revalidate(oidc_session: OidcSession, settings: Settings) -> None:
    """Return quietly while the session still stands at Keycloak.

    Raises SessionRevokedError once Keycloak refuses the refresh token (the
    oidc_sessions row is deleted first), and ProviderUnreachableError when Keycloak
    has been unanswerable for longer than the grace window.
    """
    interval = settings.oidc_revalidate_interval_seconds
    if interval <= 0 or not _configured(settings):
        return

    state = _state_for(str(oidc_session.id))
    if state.fresh(time.monotonic(), interval):
        return

    async with state.lock:
        # Re-checked inside the lock: a concurrent request for the same session
        # may have done the work, or learnt that the session is gone.
        now = time.monotonic()
        if state.revoked:
            raise SessionRevokedError
        if state.fresh(now, interval):
            return
        if (
            state.failing_since is not None
            and state.last_attempt is not None
            and now - state.last_attempt < _RETRY_INTERVAL_SECONDS
        ):
            _refuse_if_grace_expired(state, now, settings)
            return

        state.last_attempt = now
        outcome = await _ask_keycloak(oidc_session, settings)

        if outcome is _Outcome.REVOKED:
            state.revoked = True
            await _end_session(oidc_session)
            raise SessionRevokedError
        if outcome is _Outcome.UNREACHABLE:
            if state.failing_since is None:
                state.failing_since = now
            log_security_event(
                "oidc_revalidation",
                obj="oidc_session",
                result="degraded",
                reason="provider_unreachable",
            )
            _refuse_if_grace_expired(state, now, settings)
            return
        state.last_ok = now
        state.failing_since = None


def _refuse_if_grace_expired(state: _SessionState, now: float, settings: Settings) -> None:
    if (
        state.failing_since is not None
        and now - state.failing_since >= settings.oidc_revalidate_grace_seconds
    ):
        raise ProviderUnreachableError


def _stored_refresh_token(oidc_session: OidcSession, settings: Settings) -> str | None:
    try:
        token = decrypt_oidc_token(
            oidc_session.refresh_token_encrypted,
            settings.secret_key.get_secret_value(),
            secret_legacy=settings.secret_key_legacy.get_secret_value() or None,
        )
    except (InvalidToken, ValueError) as exc:
        logger.warning("Session revalidation cannot decrypt the refresh token: %s", exc)
        return None
    return token or None


async def _ask_keycloak(oidc_session: OidcSession, settings: Settings) -> _Outcome:
    from ..integrations.oidc import get_http_client, get_oidc_metadata

    refresh_token = _stored_refresh_token(oidc_session, settings)
    if refresh_token is None:
        # The provider granted no refresh token (offline_access refused) or the
        # stored one is unreadable: degrade to cookie-only, as before this path.
        return _Outcome.SKIP

    try:
        metadata = await get_oidc_metadata(settings)
    except (httpx.HTTPError, ValueError) as exc:
        logger.warning("Session revalidation cannot read OIDC metadata: %s", exc)
        return _Outcome.UNREACHABLE
    token_endpoint = (metadata or {}).get("token_endpoint")
    if not token_endpoint:
        return _Outcome.UNREACHABLE

    try:
        resp = await get_http_client().post(
            token_endpoint,
            data={
                "grant_type": "refresh_token",
                "refresh_token": refresh_token,
                "client_id": settings.oidc_client_id,
                "client_secret": settings.oidc_client_secret.get_secret_value(),
            },
            timeout=_REFRESH_TIMEOUT_SECONDS,
        )
    except httpx.HTTPError as exc:
        logger.warning("Session revalidation could not reach Keycloak: %s", exc)
        return _Outcome.UNREACHABLE

    if resp.is_success:
        # Deliberately no write. This realm has Revoke Refresh Token off, so the
        # stored token stays the valid one, and the fresh access token would only
        # ever be used to revoke at logout - where revoking the refresh token
        # ends the session anyway. A write per interval per session buys nothing.
        return _Outcome.OK
    if resp.status_code in (400, 401) and _error_code(resp) == "invalid_grant":
        return _Outcome.REVOKED
    logger.warning("Session revalidation got HTTP %s from Keycloak", resp.status_code)
    return _Outcome.UNREACHABLE


def _error_code(resp: httpx.Response) -> str | None:
    try:
        body = resp.json()
    except ValueError:
        return None
    return body.get("error") if isinstance(body, dict) else None


async def _end_session(oidc_session: OidcSession) -> None:
    """Delete the session row in its own unit of work.

    Not the request's session: the caller raises straight after, so anything
    staged there is rolled back, and this deletion must not be.
    """
    from ..db import session_scope

    async with session_scope() as s:
        await s.execute(delete(OidcSession).where(OidcSession.id == oidc_session.id))
    log_security_event(
        "session_revoked",
        obj="oidc_session",
        result="refused",
        reason="idp_invalid_grant",
        actor=str(oidc_session.user_id),
    )
