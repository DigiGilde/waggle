"""Auth endpoints: OIDC login redirect, callback, logout, and /me.

Production uses the Keycloak OIDC code-flow exclusively. A password-login
fallback is exposed at POST /api/auth/login but only when
WAGGLE_DEV_SYNTHETIC_AUTH=1; this lets developers run the app locally
without spinning up a Keycloak instance.
"""

from __future__ import annotations

import logging
import secrets
from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Cookie, Depends, Form, HTTPException, Request, Response, status
from fastapi.responses import RedirectResponse
from pydantic import BaseModel
from slowapi import Limiter
from slowapi.util import get_remote_address
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..auth import (
    ExpiredSessionError,
    InvalidSessionError,
    session_uuid,
    sign_session,
    verify_session,
    verify_session_with_iat,
)
from ..config import API_URL_PREFIX, Settings, get_settings, synthetic_sub_for
from ..integrations.oidc import (
    get_jwks,
    get_oauth,
    jwks_missing_token_kid,
    validate_id_token,
    validate_logout_token,
)
from ..models import OidcSession, User
from ..models.audit_event import AuditEventType
from ..schemas.auth import MeResponse
from ..services import audit_service, auth_service, oidc_jti_service
from .deps import _ip_hash, db_session, require_session, settings_dep
from .rate_limits import RATE_LIMITED

router = APIRouter(prefix="/auth", tags=["auth"])

# Only mounted when WAGGLE_DEV_SYNTHETIC_AUTH=1 (see create_app). Not registering
# them keeps the passwordless routes out of the schema and off the URL space
# entirely, rather than answering 404 from inside the handler.
dev_router = APIRouter(prefix="/auth", tags=["dev"], include_in_schema=False)


def _user_or_ip_key(request: Request) -> str:
    """Rate-limit bucket: the authenticated user when the session cookie verifies,
    else the remote IP.

    slowapi's key_func runs before dependency resolution, so this only does the
    cookie HMAC (no DB): a valid cookie yields a per-user bucket, so one user
    behind a shared NAT can't exhaust everyone else's budget, while endpoints hit
    without a cookie (login, backchannel-logout) stay IP-keyed. It is a per-user
    bucket, never the single global key CLAUDE.md forbids.
    """
    settings = get_settings()
    cookie = request.cookies.get(settings.cookie_name)
    if cookie:
        try:
            payload = verify_session(
                settings.secret_key.get_secret_value(),
                cookie,
                max_age=settings.cookie_max_age,
                secret_legacy=settings.secret_key_legacy.get_secret_value() or None,
            )
        except (ExpiredSessionError, InvalidSessionError):
            payload = None
        if payload:
            uid = payload.get("user_id")
            if not uid and payload.get("sub") == "waggle-user":
                uid = synthetic_sub_for(payload)
            if uid:
                return f"user:{uid}"
    return get_remote_address(request)


limiter = Limiter(key_func=_user_or_ip_key)

logger = logging.getLogger(__name__)


def get_public_host(request: Request, settings: Settings) -> str:
    """Return the configured public host, or auto-detect from the request."""
    if settings.public_host:
        return settings.public_host.rstrip("/")
    # Auto-detect: use request's base URL (scheme + host).
    return str(request.base_url).rstrip("/")


async def _jwks_for_token(settings: Settings, token: str) -> Any | None:
    """Return a JWKS able to verify `token`, forcing one refetch on a kid-miss.

    Keycloak key rotation signs new tokens with a new kid while the cached JWKS
    (1h TTL) still holds only the old key; without this a legitimate login would
    401 until the cache expired. Bounded to one forced refetch, itself throttled
    inside get_jwks.
    """
    jwks = await get_jwks(settings)
    if jwks is not None and jwks_missing_token_kid(jwks, token):
        refreshed = await get_jwks(settings, force_refresh=True)
        if refreshed is not None:
            jwks = refreshed
    return jwks


async def build_keycloak_end_session_url(
    request: Request,
    settings: Settings,
    oidc_session: OidcSession,
    extra_params: dict[str, str] | None = None,
) -> str | None:
    """Construct the Keycloak end-session URL for redirect-after-logout.

    Returns None when discovery metadata is unavailable or no end-session
    endpoint is configured. Decryption failures of the id_token degrade
    gracefully (URL built without id_token_hint).
    """
    from urllib.parse import urlencode

    from ..crypto import decrypt_oidc_token
    from ..integrations.oidc import get_oidc_metadata

    metadata = await get_oidc_metadata(settings)
    if metadata is None:
        return None
    end_session_endpoint = metadata.get("end_session_endpoint", "")
    if not end_session_endpoint:
        return None

    public_host = get_public_host(request, settings)
    params: dict[str, str] = {"post_logout_redirect_uri": public_host or "/"}
    if extra_params:
        params.update(extra_params)
    try:
        id_token_str = decrypt_oidc_token(
            oidc_session.id_token_encrypted, settings.secret_key.get_secret_value()
        )
        if id_token_str:
            params["id_token_hint"] = id_token_str
    except Exception as exc:  # noqa: BLE001 - degrade gracefully, URL still usable
        logger.warning("end-session id_token decrypt failed: %s", exc)
    return f"{end_session_endpoint}?{urlencode(params)}"


@router.get("/login")
async def login(
    request: Request,
    settings: Annotated[Settings, Depends(settings_dep)],
) -> Response:
    """Start the login flow. Point a browser at this; a client cannot drive it.

    Answers 302 to the identity provider, having stored a PKCE verifier, a
    state and a nonce in a short-lived `waggle_oidc_state` cookie. The provider
    sends the browser back to `GET /api/auth/callback`, and that is where the
    session cookie is set. Fetching this URL programmatically yields a redirect
    you cannot complete: the exchange only works if one browser keeps the state
    cookie for the whole round trip.

    501 when this instance has no OIDC issuer configured.
    """
    oauth = get_oauth(settings)
    if oauth is None or not settings.oidc_issuer:
        raise HTTPException(
            status_code=status.HTTP_501_NOT_IMPLEMENTED,
            detail="OIDC is not configured on this instance",
        )
    public_host = get_public_host(request, settings)
    redirect_uri = f"{public_host}{API_URL_PREFIX}/auth/callback"

    extra_kwargs: dict[str, str] = {}
    nonce = secrets.token_urlsafe(32)
    request.session["nonce"] = nonce
    extra_kwargs["nonce"] = nonce

    return await oauth.keycloak.authorize_redirect(
        request,
        redirect_uri,
        **extra_kwargs,
    )


@router.get("/callback", responses=RATE_LIMITED)
@limiter.limit(
    "10/minute",
    exempt_when=lambda: get_settings().environment != "production",
)
async def callback(
    request: Request,
    session: Annotated[AsyncSession, Depends(db_session)],
    settings: Annotated[Settings, Depends(settings_dep)],
    response: Response,
) -> Response:
    """Finish the login flow. The identity provider redirects a browser here.

    Not callable: the authorization code arrives with a state that is only
    valid against the `waggle_oidc_state` cookie set by `GET /api/auth/login`,
    in the same browser, and it is single-use. State, PKCE and nonce are
    checked, then the id_token's claims on top of that.

    On success the user and the OIDC session are created or updated, the signed
    `waggle_session` cookie is set, and the browser is sent to `/welkom` when
    the terms are not yet accepted or to `/` otherwise. That cookie is what a
    client needs: read it out of the browser once and send it with every
    request.

    400 on a failed code exchange or a missing id_token, 401 when the id_token
    does not validate, 501 without OIDC configured, 503 when the provider's
    JWKS cannot be reached. Rate limit: 10/minute per IP, production only.
    """
    oauth = get_oauth(settings)
    if oauth is None:
        raise HTTPException(
            status_code=status.HTTP_501_NOT_IMPLEMENTED,
            detail="OIDC is not configured on this instance",
        )

    try:
        token_data = await oauth.keycloak.authorize_access_token(request)
    except Exception as exc:
        logger.warning("OIDC callback error during token exchange: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"OIDC callback failed: {exc}",
        ) from exc

    id_token_str = token_data.get("id_token", "")
    if not id_token_str:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No id_token in token response",
        )

    jwks = await _jwks_for_token(settings, id_token_str)
    if jwks is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="JWKS unavailable - cannot validate id_token",
        )

    # Pop nonce from session - single-use; absence is treated as None (no check).
    expected_nonce = request.session.pop("nonce", None)
    claims = validate_id_token(id_token_str, jwks, settings, expected_nonce=expected_nonce)
    if claims is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="id_token validation failed",
        )

    user = await auth_service.upsert_user_from_claims(session, claims)

    # Parse expires_in from token response to derive expires_at.
    from datetime import UTC, datetime, timedelta

    expires_in = int(token_data.get("expires_in", 300))
    expires_at = datetime.now(UTC) + timedelta(seconds=expires_in)

    # Extract the Keycloak session ID for backchannel-logout matching.
    keycloak_sid = claims.get("sid")

    oidc_session = await auth_service.create_oidc_session(
        session=session,
        user=user,
        refresh_token=token_data.get("refresh_token", ""),
        access_token=token_data.get("access_token", ""),
        id_token=id_token_str,
        expires_at=expires_at,
        secret_key=settings.secret_key.get_secret_value(),
        keycloak_sid=keycloak_sid,
    )

    await audit_service.emit_event(
        session,
        AuditEventType.ACCOUNT_LOGIN,
        user_id=user.id,
        ip_hash=_ip_hash(request, settings.secret_key.get_secret_value()),
    )
    await session.commit()

    cookie_payload = {"user_id": str(user.id), "oidc_session_id": str(oidc_session.id)}
    cookie_value = sign_session(settings.secret_key.get_secret_value(), cookie_payload)

    # Determine redirect target: new users go to /welkom (terms page), others to /.
    public_host = get_public_host(request, settings)
    redirect_to = f"{public_host}/welkom" if user.terms_accepted_at is None else public_host or "/"

    redirect_response = RedirectResponse(url=redirect_to, status_code=302)
    redirect_response.set_cookie(
        key=settings.cookie_name,
        value=cookie_value,
        max_age=settings.cookie_max_age,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
        path="/",
    )
    return redirect_response


@router.post("/logout")
async def logout(
    request: Request,
    session: Annotated[AsyncSession, Depends(db_session)],
    _session_payload: Annotated[dict, Depends(require_session)],
    settings: Annotated[Settings, Depends(settings_dep)],
    response: Response,
) -> dict:
    """Revoke OIDC tokens, clear the session cookie, return the Keycloak end-session URL.

    Best-effort: revocation failures are logged but do not block logout.
    The local OidcSession row is always deleted.

    Returns the Keycloak end-session URL as `logout_url` (or null) instead of a
    302. The frontend navigates the browser there top-level so Keycloak's SSO
    session is actually terminated; a fetch that merely follows a 302 swallows
    that cross-origin end-session request, leaving the SSO session alive.
    Mirrors DELETE /api/me.
    """
    payload = _session_payload
    oidc_session_id = session_uuid(payload.get("oidc_session_id"))

    keycloak_end_session_url: str | None = None

    if oidc_session_id is not None:
        result = await session.execute(select(OidcSession).where(OidcSession.id == oidc_session_id))
        oidc_session = result.scalar_one_or_none()

        if oidc_session:
            keycloak_end_session_url = await build_keycloak_end_session_url(
                request, settings, oidc_session
            )
            await auth_service.revoke_oidc_session(oidc_session, settings)
            await audit_service.emit_event(
                session,
                AuditEventType.ACCOUNT_LOGOUT,
                user_id=oidc_session.user_id,
                ip_hash=_ip_hash(request, settings.secret_key.get_secret_value()),
            )
            await session.delete(oidc_session)
            await session.commit()

    response.delete_cookie(key=settings.cookie_name, path="/")
    return {"logout_url": keycloak_end_session_url}


@router.post("/backchannel-logout", responses=RATE_LIMITED)
@limiter.limit(
    "60/minute",
    exempt_when=lambda: get_settings().environment != "production",
)
async def backchannel_logout(
    request: Request,
    session: Annotated[AsyncSession, Depends(db_session)],
    settings: Annotated[Settings, Depends(settings_dep)],
    logout_token: Annotated[str, Form()],
) -> Response:
    """OIDC back-channel logout. The identity provider calls this, not a client.

    Listed here so that anyone debugging single-sign-out can see it exists. You
    cannot call it: the form field `logout_token` is a JWT minted and signed by
    the identity provider, checked here against its JWKS, and refused on a
    replayed `jti`, a missing `events` claim, a present `nonce` or an `iat`
    older than two minutes.

    A valid token deletes the matching session immediately, so the browser's
    next `GET /api/auth/me` answers 401 without waiting for anything to expire.
    Server-to-server, so it is the one mutating route exempt from the Origin
    check (see middleware.py). 400 on a token that does not hold up, 200 once
    it does, whether or not it matched a session.

    Rate limit: 60/minute, production only.
    Spec: https://openid.net/specs/openid-connect-backchannel-1_0.html
    """
    # Fetch JWKS - needed for signature validation.
    jwks = await _jwks_for_token(settings, logout_token)
    if jwks is None:
        logger.warning("backchannel_logout: JWKS unavailable, rejecting token")
        return Response(status_code=400, headers={"Cache-Control": "no-store"})

    claims = validate_logout_token(logout_token, jwks, settings)
    if claims is None:
        logger.warning("backchannel_logout: logout_token validation failed")
        return Response(status_code=400, headers={"Cache-Control": "no-store"})

    # Replay protection: each jti may only be processed once.
    jti = claims["jti"]
    if not await oidc_jti_service.check_and_store_jti(session, jti):
        logger.warning("backchannel_logout: replay detected for jti=%s", jti)
        return Response(status_code=400, headers={"Cache-Control": "no-store"})

    sid = claims.get("sid")
    sub = claims.get("sub")

    if sid:
        # Preferred path: match by Keycloak session ID (one specific session).
        result = await session.execute(select(OidcSession).where(OidcSession.keycloak_sid == sid))
        oidc_session = result.scalar_one_or_none()
        if oidc_session is None:
            logger.info("backchannel_logout_no_session sid=%s", sid)
        else:
            await session.delete(oidc_session)
            await session.commit()
            logger.info(
                "backchannel_logout_processed user_id=%s sid=%s",
                oidc_session.user_id,
                sid,
            )
    else:
        # Fallback: match by user subject - deletes all sessions for that user
        # (covers multi-device scenarios where all sessions must be invalidated).
        # validate_logout_token guarantees at least one of sid/sub is present,
        # so reaching here implies sub is set.
        assert sub is not None  # noqa: S101 - invariant from validate_logout_token
        result = await session.execute(select(OidcSession).join(User).where(User.oidc_sub == sub))
        sessions_to_delete = result.scalars().all()
        count = len(sessions_to_delete)
        for s in sessions_to_delete:
            await session.delete(s)
        if count:
            await session.commit()
        logger.info(
            "backchannel_logout_processed sub=%s deleted=%d sessions",
            sub,
            count,
        )

    return Response(
        status_code=200,
        headers={"Cache-Control": "no-store"},
    )


def _maybe_renew_session_cookie(
    response: Response,
    settings: Settings,
    payload: dict,
    signed_at: datetime,
) -> None:
    age = (datetime.now(UTC) - signed_at).total_seconds()
    if age < settings.cookie_renewal_threshold_seconds:
        return
    response.set_cookie(
        key=settings.cookie_name,
        value=sign_session(
            settings.secret_key.get_secret_value(),
            payload,
            secret_legacy=settings.secret_key_legacy.get_secret_value() or None,
        ),
        max_age=settings.cookie_max_age,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
        path="/",
    )


@router.get("/me", response_model_exclude_unset=True)
async def me(
    session: Annotated[AsyncSession, Depends(db_session)],
    settings: Annotated[Settings, Depends(settings_dep)],
    response: Response,
    session_cookie: Annotated[str | None, Cookie(alias="waggle_session")] = None,
) -> MeResponse:
    """Return the current user's identity.

    We deliberately do not refresh the OIDC access token here. The session-
    cookie is the source of truth for login state; upstream revocation is
    signalled via /api/auth/backchannel-logout.
    """
    if not session_cookie:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="not authenticated")
    try:
        payload, signed_at = verify_session_with_iat(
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

    # Legacy synthetic-auth path for dev/tests.
    if payload.get("sub") == "waggle-user":
        if not settings.dev_synthetic_auth:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="legacy session - re-login via OIDC",
            )
        from ..config import synthetic_sub_for

        synth_user = (
            await session.execute(select(User).where(User.oidc_sub == synthetic_sub_for(payload)))
        ).scalar_one_or_none()
        accepted_at = synth_user.terms_accepted_at if synth_user is not None else None
        extra: dict[str, Any] = {}
        if synth_user is not None:
            extra["user_id"] = synth_user.id
            extra["email"] = synth_user.email
        if settings.dry_run:
            extra["dry_run"] = True
        _maybe_renew_session_cookie(response, settings, payload, signed_at)
        return MeResponse(
            authenticated=True,
            terms_accepted=accepted_at is not None,
            terms_accepted_at=accepted_at.isoformat() if accepted_at is not None else None,
            **extra,
        )

    user_id = session_uuid(payload.get("user_id"))
    oidc_session_id = session_uuid(payload.get("oidc_session_id"))

    if user_id is None or oidc_session_id is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="invalid session payload"
        )

    user = (await session.execute(select(User).where(User.id == user_id))).scalar_one_or_none()
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="user not found")

    oidc_session = (
        await session.execute(select(OidcSession).where(OidcSession.id == oidc_session_id))
    ).scalar_one_or_none()
    if oidc_session is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="session not found")
    if oidc_session.user_id != user_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="session-user mismatch"
        )

    extra = {"dry_run": True} if settings.dry_run else {}
    _maybe_renew_session_cookie(response, settings, payload, signed_at)
    return MeResponse(
        authenticated=True,
        user_id=user.id,
        email=user.email,
        terms_accepted=user.terms_accepted_at is not None,
        terms_accepted_at=(
            user.terms_accepted_at.isoformat() if user.terms_accepted_at is not None else None
        ),
        **extra,
    )


@dev_router.post("/login")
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
    # incident signal (the Settings validator already vetoes prod+flag).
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


@dev_router.post("/dev-switch")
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

    from ..config import synthetic_user_by_key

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


@dev_router.post("/dev-reset-terms")
async def dev_reset_terms(
    payload: Annotated[dict, Depends(require_session)],
    session: Annotated[AsyncSession, Depends(db_session)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> dict:
    """Dev-only: clear the current synthetic user's terms so /welkom shows again."""
    from ..config import synthetic_sub_for

    user = (
        await session.execute(select(User).where(User.oidc_sub == synthetic_sub_for(payload)))
    ).scalar_one_or_none()
    if user is not None:
        user.terms_accepted_at = None
        user.terms_version = None
        await session.commit()
    return {"reset": True}


def _reset_lockout_for_tests() -> None:
    """No-op kept for backward-compat with the integration test conftest."""
