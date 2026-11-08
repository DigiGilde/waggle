"""OIDC authentication service: user upsert, session creation, token revocation."""

from __future__ import annotations

import logging
from datetime import datetime, timedelta
from typing import Any, cast

import httpx
from cryptography.fernet import InvalidToken
from sqlalchemy import CursorResult, delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import Settings, get_settings
from ..crypto import decrypt_oidc_token, encrypt_oidc_token
from ..models import OidcSession, User
from ..models.base import utcnow

logger = logging.getLogger(__name__)


def idle_session_cutoff(settings: Settings | None = None) -> datetime:
    """Sessions unused since this moment can no longer be reached by a cookie."""
    s = settings or get_settings()
    return utcnow() - timedelta(seconds=s.cookie_max_age)


async def purge_idle_oidc_sessions(session: AsyncSession) -> int:
    """Delete oidc_sessions whose sliding cookie window has run out.

    Falls back to created_at because last_seen_at stays NULL until the request
    middleware stamps it, which never happens for an abandoned login.
    """
    result = cast(
        CursorResult,
        await session.execute(
            delete(OidcSession).where(
                func.coalesce(OidcSession.last_seen_at, OidcSession.created_at)
                < idle_session_cutoff()
            )
        ),
    )
    return result.rowcount or 0


async def upsert_user_from_claims(session: AsyncSession, claims: dict[str, Any]) -> User:
    """Create or update a User from OIDC id_token claims.

    Looks up by oidc_sub (immutable). Updates email on each login - the IdP
    is authoritative for the email claim. Returns the User.
    """
    sub = claims["sub"]
    email = claims.get("email", "")

    result = await session.execute(select(User).where(User.oidc_sub == sub))
    user = result.scalar_one_or_none()

    if user is None:
        # Two callbacks for one new user (two tabs) can both get here first.
        created = cast(
            CursorResult,
            await session.execute(
                insert(User)
                .values(oidc_sub=sub, email=email)
                .on_conflict_do_nothing(index_elements=[User.oidc_sub])
            ),
        )
        user = (await session.execute(select(User).where(User.oidc_sub == sub))).scalar_one()
        if created.rowcount:
            logger.info("New user created from OIDC claims: sub=%s", sub)
    else:
        if user.email != email and email:
            user.email = email
            logger.debug("Updated email for user sub=%s", sub)

    await session.flush()
    return user


async def create_oidc_session(
    session: AsyncSession,
    user: User,
    refresh_token: str,
    access_token: str,
    id_token: str,
    expires_at: datetime,
    secret_key: str,
    keycloak_sid: str | None = None,
) -> OidcSession:
    """Encrypt tokens and write a new OidcSession row. Returns the session.

    keycloak_sid is the 'sid' claim from the ID token; stored to enable
    backchannel-logout matching (POST /api/auth/backchannel-logout).
    """
    oidc_session = OidcSession(
        user_id=user.id,
        refresh_token_encrypted=encrypt_oidc_token(refresh_token, secret_key),
        access_token_encrypted=encrypt_oidc_token(access_token, secret_key),
        id_token_encrypted=encrypt_oidc_token(id_token, secret_key),
        expires_at=expires_at,
        keycloak_sid=keycloak_sid,
    )
    session.add(oidc_session)
    await session.flush()
    return oidc_session


async def revoke_oidc_session(oidc_session: OidcSession, settings: Settings) -> None:
    """Best-effort revocation of the refresh and access tokens at Keycloak.

    Calls Keycloak's /revoke endpoint for both tokens. Logs failures but does
    not raise - the caller should still delete the local session row.
    """
    from ..integrations.oidc import get_oidc_metadata

    metadata = await get_oidc_metadata(settings)
    if not metadata:
        logger.warning("Cannot revoke tokens: OIDC metadata unavailable")
        return

    revocation_endpoint = metadata.get("revocation_endpoint", "")
    if not revocation_endpoint:
        logger.warning("Cannot revoke tokens: revocation_endpoint missing from metadata")
        return

    secret_key = settings.secret_key.get_secret_value()
    secret_legacy = settings.secret_key_legacy.get_secret_value() or None
    tokens_to_revoke = []

    try:
        # No Fernet ttl: HKDF+Fernet encryption is the protection on its own.
        refresh_token = decrypt_oidc_token(
            oidc_session.refresh_token_encrypted,
            secret_key,
            secret_legacy=secret_legacy,
        )
        tokens_to_revoke.append(("refresh_token", refresh_token))
    except (InvalidToken, ValueError) as exc:
        logger.warning("Could not decrypt refresh_token for revocation: %s", exc)

    try:
        access_token = decrypt_oidc_token(
            oidc_session.access_token_encrypted,
            secret_key,
            secret_legacy=secret_legacy,
        )
        tokens_to_revoke.append(("access_token", access_token))
    except (InvalidToken, ValueError) as exc:
        logger.warning("Could not decrypt access_token for revocation: %s", exc)

    if not tokens_to_revoke:
        return

    async with httpx.AsyncClient(timeout=10) as client:
        for token_type_hint, token in tokens_to_revoke:
            try:
                resp = await client.post(
                    revocation_endpoint,
                    data={
                        "token": token,
                        "token_type_hint": token_type_hint,
                        "client_id": settings.oidc_client_id,
                        "client_secret": settings.oidc_client_secret.get_secret_value(),
                    },
                )
                if not resp.is_success:
                    logger.warning(
                        "Revocation of %s returned %s", token_type_hint, resp.status_code
                    )
                else:
                    logger.debug("Revoked %s for session %s", token_type_hint, oidc_session.id)
            except httpx.HTTPError as exc:
                logger.warning("Revocation request for %s failed: %s", token_type_hint, exc)
