"""Request-scoped dependencies for FastAPI routes."""

import hashlib
from collections.abc import AsyncIterator
from typing import Annotated

from fastapi import Cookie, Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..auth import (
    ExpiredSessionError,
    InvalidSessionError,
    verify_session,
)
from ..config import DEV_SYNTHETIC_OIDC_SUB, Settings, get_settings
from ..crypto import decrypt_token
from ..db import get_session
from ..integrations import MattermostClient
from ..models import ConnectedAccount, User
from ..security import validate_base_url_safe


async def db_session() -> AsyncIterator[AsyncSession]:
    async for s in get_session():
        yield s


def settings_dep() -> Settings:
    return get_settings()


def require_session(
    session_cookie: str | None = Cookie(default=None, alias="waggle_session"),
    settings: Settings = Depends(settings_dep),
) -> dict:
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
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="session expired"
        ) from None
    except InvalidSessionError:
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
        # Synthetic auth path: look up the dev-user.
        user = (
            await session.execute(select(User).where(User.oidc_sub == DEV_SYNTHETIC_OIDC_SUB))
        ).scalar_one_or_none()
        if user is None:
            raise HTTPException(
                status_code=500,
                detail="synthetic dev-user missing - schema bootstrap failed",
            )
        return user

    user_id = payload.get("user_id")
    if not user_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="invalid session payload"
        )

    oidc_session_id = payload.get("oidc_session_id")
    if not oidc_session_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="invalid session payload"
        )

    # Verify the OIDC session exists and belongs to the claimed user_id.
    # Without this check a forger holding any valid cookie could swap in another
    # user's oidc_session_id and access mixed-state.
    from ..models import OidcSession

    oidc_session = (
        await session.execute(select(OidcSession).where(OidcSession.id == oidc_session_id))
    ).scalar_one_or_none()
    if oidc_session is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="session not found")
    if oidc_session.user_id != user_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="session-user mismatch"
        )

    user = (await session.execute(select(User).where(User.id == user_id))).scalar_one_or_none()
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="user not found")
    return user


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


async def get_mm_client_for_user(
    session: AsyncSession = Depends(db_session),
    settings: Settings = Depends(settings_dep),
    user: User = Depends(require_user),
) -> MattermostClient:
    """Factory: build a MattermostClient for the current session-user's MM account.

    Raises 404 if no MM account is connected, 500 if meta.base_url is missing
    or fails SSRF validation.
    """
    q = select(ConnectedAccount).where(
        ConnectedAccount.provider == "mattermost",
        ConnectedAccount.user_id == user.id,
    )
    account = (await session.execute(q)).scalar_one_or_none()
    if account is None or account.status != "ok":
        raise HTTPException(status_code=404, detail="mattermost not linked")
    meta = account.meta or {}
    base_url = meta.get("base_url")
    if not base_url:
        raise HTTPException(status_code=500, detail="base_url missing")
    try:
        validate_base_url_safe(base_url)
    except ValueError as exc:
        # Defense-in-depth: do not echo the URL back in the response.
        raise HTTPException(status_code=500, detail="base_url invalid") from exc
    token = decrypt_token(
        account.token_encrypted,
        settings.secret_key.get_secret_value(),
        secret_legacy=settings.secret_key_legacy.get_secret_value() or None,
    )
    return MattermostClient(base_url, token)


def _ip_hash(request: Request, secret_key: str) -> str:
    """Return a short HMAC-ish hash of the requester's IP, suitable for audit logs."""
    ip = request.client.host if request.client else "unknown"
    return hashlib.sha256(f"{ip}:{secret_key}".encode()).hexdigest()[:32]
