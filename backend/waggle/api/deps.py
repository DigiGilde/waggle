"""Request-scoped dependencies for FastAPI routes."""

import hashlib
import hmac
import uuid
from collections.abc import AsyncIterator
from typing import Annotated

from fastapi import Depends, HTTPException, Request, Security, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..auth import (
    ExpiredSessionError,
    InvalidSessionError,
    session_uuid,
    verify_session,
)
from ..config import Settings, get_settings
from ..crypto import decrypt_token, ip_hash_key
from ..db import get_session
from ..integrations import MattermostClient, client_factory
from ..models import ConnectedAccount, OidcSession, User
from ..models.account import AccountStatus
from ..security import mm_api_base_url, validate_base_url_safe
from ..security_events import log_security_event
from .session_cookie import read_session_cookie, session_cookie_scheme


async def db_session() -> AsyncIterator[AsyncSession]:
    async for s in get_session():
        yield s


def settings_dep() -> Settings:
    return get_settings()


def require_session(
    request: Request,
    settings: Settings = Depends(settings_dep),
    _scheme: Annotated[str | None, Security(session_cookie_scheme)] = None,
) -> dict:
    session_cookie = read_session_cookie(request, settings)
    if not session_cookie:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="not authenticated")
    try:
        return verify_session(
            settings.secret_key.get_secret_value(),
            session_cookie,
            max_age=settings.cookie_max_age,
            secret_legacy=settings.secret_key_legacy.get_secret_value() or None,
        )
    except ExpiredSessionError:
        log_security_event(
            "session_refused", obj=settings.cookie_name, result="refused", reason="expired"
        )
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="session expired"
        ) from None
    except InvalidSessionError:
        log_security_event(
            "session_refused", obj=settings.cookie_name, result="refused", reason="signature"
        )
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="invalid session"
        ) from None


async def require_user(
    session: Annotated[AsyncSession, Depends(db_session)],
    _session_payload: Annotated[dict, Depends(require_session)],
    settings: Settings = Depends(settings_dep),
) -> User:
    """Return the current User from the session-cookie payload.

    New shape: {"user_id": "<uuid>", "oidc_session_id": "<uuid>"}
    Legacy shape: {"sub": "waggle-user"} - only accepted when
    WAGGLE_DEV_SYNTHETIC_AUTH=1 (for local dev and integration tests).
    """
    payload = _session_payload

    if payload.get("sub") == "waggle-user":
        if not settings.dev_synthetic_auth:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="legacy session - re-login via OIDC",
            )
        # Synthetic auth path: resolve the (possibly switched) dev-user.
        from ..config import synthetic_sub_for

        user = (
            await session.execute(select(User).where(User.oidc_sub == synthetic_sub_for(payload)))
        ).scalar_one_or_none()
        if user is None:
            raise HTTPException(
                status_code=500,
                detail="synthetic dev-user missing - schema bootstrap failed",
            )
        return user

    user_id = session_uuid(payload.get("user_id"))
    if user_id is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="invalid session payload"
        )

    oidc_session_id = session_uuid(payload.get("oidc_session_id"))
    if oidc_session_id is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="invalid session payload"
        )

    # Verify the OIDC session exists and belongs to the claimed user_id.
    # Without this check a forger holding any valid cookie could swap in another
    # user's oidc_session_id and access mixed-state.
    oidc_session = (
        await session.execute(select(OidcSession).where(OidcSession.id == oidc_session_id))
    ).scalar_one_or_none()
    if oidc_session is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="session not found")
    if oidc_session.user_id != user_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="session-user mismatch"
        )
    await enforce_session_revalidation(oidc_session, settings)

    user = (await session.execute(select(User).where(User.id == user_id))).scalar_one_or_none()
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="user not found")
    return user


async def enforce_session_revalidation(oidc_session: OidcSession, settings: Settings) -> None:
    """Refuse a session Keycloak no longer stands behind.

    The synthetic dev-user never reaches here: it has no OidcSession row, so
    nothing calls out for it.
    """
    from ..services import oidc_revalidation

    try:
        await oidc_revalidation.revalidate(oidc_session, settings)
    except oidc_revalidation.SessionRevokedError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="session ended at the identity provider",
        ) from None
    except oidc_revalidation.ProviderUnreachableError:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="identity provider unreachable",
        ) from None


async def require_terms_accepted(
    user: Annotated[User, Depends(require_user)],
) -> User:
    """Dependency that blocks access when the user has not accepted terms.

    Raises Problem 403 (terms-not-accepted) so the frontend can redirect to /welkom.
    Import Problem lazily to avoid a circular import with api.problems.
    """
    if user.terms_accepted_at is None:
        from .problems import Problem

        raise Problem(
            status=403,
            type_uri="/problems/terms-not-accepted",
            title="Gebruiksvoorwaarden niet geaccepteerd",
            detail="Accepteer de gebruiksvoorwaarden om door te gaan.",
        )
    return user


def build_mm_client(account: ConnectedAccount, settings: Settings) -> MattermostClient:
    """Build a MattermostClient from a specific connected account.

    Caller is responsible for status/ownership checks. Raises 500 if the
    account row has no base_url (should be impossible post-migration) or if
    the stored base_url fails SSRF validation - defense-in-depth, matching
    the avatar path; existing accounts were already gated at write time.
    """
    if not account.base_url:
        raise HTTPException(status_code=500, detail="base_url missing")
    try:
        validate_base_url_safe(account.base_url)
    except ValueError as exc:
        # Defense-in-depth: do not echo the URL back in the response.
        raise HTTPException(status_code=500, detail="base_url invalid") from exc
    token = decrypt_token(
        account.token_encrypted,
        settings.secret_key.get_secret_value(),
        secret_legacy=settings.secret_key_legacy.get_secret_value() or None,
    )
    return MattermostClient(mm_api_base_url(account.base_url), token)


async def mm_account_or_404(
    session: AsyncSession, user_id: uuid.UUID, account_id: uuid.UUID | None
) -> ConnectedAccount:
    """The caller's own linked account, or 404. One query, so a route that needs
    both a client and the raw row does not go to the database twice."""
    if not account_id:
        raise HTTPException(status_code=404, detail="mattermost not linked")
    q = select(ConnectedAccount).where(
        ConnectedAccount.id == account_id,
        ConnectedAccount.user_id == user_id,
    )
    account = (await session.execute(q)).scalar_one_or_none()
    if account is None or account.status != AccountStatus.OK:
        raise HTTPException(status_code=404, detail="mattermost not linked")
    return account


def mm_client_for_account(
    account: ConnectedAccount, settings: Settings, *, saved_root_id: str | None = None
) -> MattermostClient:
    """`saved_root_id` is read by the dev mock only; the real client ignores it."""
    factory = client_factory()
    if factory is not None:
        return factory(saved_root_id=saved_root_id)
    return build_mm_client(account, settings)


async def get_mm_client_for_card(
    session: AsyncSession,
    settings: Settings,
    user_id: uuid.UUID,
    account_id: uuid.UUID | None,
    *,
    saved_root_id: str | None = None,
) -> MattermostClient:
    """Resolve the MM client for the server a card/post belongs to.

    Looks the account up by id (scoped to the owning user). Raises 404 if
    the card has no account, the account is gone, or its token is not ok.

    `saved_root_id` is read by the dev mock only; the real client ignores it.
    """
    account = await mm_account_or_404(session, user_id, account_id)
    return mm_client_for_account(account, settings, saved_root_id=saved_root_id)


def _ip_hash(request: Request, secret_key: str) -> str:
    """Return a short HMAC of the requester's IP, suitable for audit logs.

    Rows predating this carry the old `sha256(ip:secret)` digest and stop
    correlating: re-hashing would need the raw addresses, which are not stored.
    """
    ip = request.client.host if request.client else "unknown"
    return hmac.new(ip_hash_key(secret_key), ip.encode(), hashlib.sha256).hexdigest()[:32]
