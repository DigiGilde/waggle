"""Dev-only auth routes: passwordless login, persona switch, terms reset.

Lives outside the `waggle` package on purpose. POST /api/auth/login mints a
valid session cookie without a credential, so the handler itself must not exist
in a production image - registration behind a flag is one layer, absence is the
second. `create_app` mounts this router only when synthetic auth is on, and
refuses to boot at all when that flag is set with WAGGLE_ENVIRONMENT=production.

Production authentication is the OIDC code flow in `waggle.api.auth`, which is
where every route here used to live.
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from waggle.api.deps import db_session, require_session, settings_dep
from waggle.auth import sign_session
from waggle.config import Settings, synthetic_sub_for, synthetic_user_by_key
from waggle.models import User

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/auth", tags=["dev"], include_in_schema=False)


@router.post("/login")
async def dev_password_login(
    response: Response,
    settings: Annotated[Settings, Depends(settings_dep)],
) -> dict:
    """Dev-only login - mints a synthetic-user cookie without a password.

    Active only when WAGGLE_DEV_SYNTHETIC_AUTH=1. Production uses the OIDC
    code-flow via GET /api/auth/login. This POST exists so the e2e suite and
    local-dev (without a running Keycloak) can mint a session cookie. Issues
    the legacy {"sub": "waggle-user"} payload which require_user resolves to
    the synthetic dev-user via the same dev-fallback path.
    """
    # Loud on purpose: this mints a passwordless session. It must only ever
    # appear in dev/test logs - a single line in a production log stream is an
    # incident signal (create_app already vetoes prod+flag).
    logger.warning(
        "synthetic dev-login: minting passwordless session "
        "(WAGGLE_DEV_SYNTHETIC_AUTH=1, environment=%s)",
        settings.environment,
    )
    token = sign_session(settings.secret_key.get_secret_value(), {"sub": "waggle-user"})
    response.set_cookie(
        key=settings.cookie_name,
        value=token,
        max_age=settings.cookie_max_age,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
        path="/",
    )
    return {"authenticated": True}


class _DevSwitchBody(BaseModel):
    user: str


@router.post("/dev-switch")
async def dev_switch_user(
    body: _DevSwitchBody,
    response: Response,
    session: Annotated[AsyncSession, Depends(db_session)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> dict:
    """Dev-only: switch the active synthetic user (build-gated UI calls this).

    The chosen persona must be in the fixed DEV_SYNTHETIC_USERS allowlist - it
    cannot name an arbitrary user. The target row is created on demand so
    switching works even before `just dev-seed` has run for that persona.
    """
    persona = synthetic_user_by_key(body.user)
    if persona is None:
        raise HTTPException(status_code=400, detail="unknown dev user")

    logger.warning(
        "synthetic dev-switch: minting passwordless session for persona=%s "
        "(WAGGLE_DEV_SYNTHETIC_AUTH=1, environment=%s)",
        persona["key"],
        settings.environment,
    )

    existing = (
        await session.execute(select(User).where(User.oidc_sub == persona["oidc_sub"]))
    ).scalar_one_or_none()
    if existing is None:
        session.add(
            User(
                oidc_sub=persona["oidc_sub"],
                email=persona["email"],
                terms_accepted_at=datetime.now(UTC),
                terms_version=1,
            )
        )
        await session.commit()

    token = sign_session(
        settings.secret_key.get_secret_value(),
        {"sub": "waggle-user", "dev_user": persona["oidc_sub"]},
    )
    response.set_cookie(
        key=settings.cookie_name,
        value=token,
        max_age=settings.cookie_max_age,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
        path="/",
    )
    return {"user": persona["key"]}


@router.post("/dev-reset-terms")
async def dev_reset_terms(
    payload: Annotated[dict, Depends(require_session)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> dict:
    """Dev-only: clear the current synthetic user's terms so /welkom shows again."""
    user = (
        await session.execute(select(User).where(User.oidc_sub == synthetic_sub_for(payload)))
    ).scalar_one_or_none()
    if user is not None:
        user.terms_accepted_at = None
        user.terms_version = None
        await session.commit()
    return {"reset": True}
