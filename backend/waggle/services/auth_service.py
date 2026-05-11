"""OIDC authentication service: user upsert, session management, token refresh/revoke."""

from __future__ import annotations

import logging
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from cryptography.fernet import InvalidToken
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import Settings
from ..crypto import decrypt_oidc_token, encrypt_oidc_token
from ..models import OidcSession, User

logger = logging.getLogger(__name__)


def _refresh_token_ttl(oidc_session: OidcSession) -> int:
    """Cap refresh-token decrypt-window to session-lifetime + 7d buffer."""
    expires_aware = (
        oidc_session.expires_at
        if oidc_session.expires_at.tzinfo
        else oidc_session.expires_at.replace(tzinfo=UTC)
    )
    age_seconds = int((expires_aware - datetime.now(UTC)).total_seconds())
    return max(0, age_seconds) + 7 * 24 * 3600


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
        user = User(oidc_sub=sub, email=email)
        session.add(user)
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


async def refresh_session_if_due(
    db_session: AsyncSession,
    oidc_session: OidcSession,
    settings: Settings,
) -> bool:
    """Refresh the OIDC session if the access token expires within 60 seconds.

    Hits Keycloak's token endpoint with grant_type=refresh_token, updates the
    encrypted tokens and expires_at in place.

    Returns True on success, False when Keycloak returns invalid_grant (the
    session is no longer valid and the caller should drop it).
    """
    now = datetime.now(UTC)
    if oidc_session.expires_at.tzinfo is None:
        # Make naive datetime timezone-aware (UTC) for comparison.
        expires_aware = oidc_session.expires_at.replace(tzinfo=UTC)
    else:
        expires_aware = oidc_session.expires_at

    if expires_aware > now + timedelta(seconds=60):
        return True  # Still fresh enough - no refresh needed.

    secret_key = settings.secret_key.get_secret_value()
    secret_legacy = settings.secret_key_legacy.get_secret_value() or None
    refresh_token = decrypt_oidc_token(
        oidc_session.refresh_token_encrypted,
        secret_key,
        ttl_seconds=_refresh_token_ttl(oidc_session),
        secret_legacy=secret_legacy,
    )

    # Discover the token endpoint via OIDC metadata.
    from ..integrations.oidc import get_oidc_metadata

    metadata = await get_oidc_metadata(settings)
    if not metadata:
        logger.warning("Cannot refresh session: OIDC metadata unavailable")
        return False

    token_endpoint = metadata.get("token_endpoint", "")
    if not token_endpoint:
        logger.warning("Cannot refresh session: token_endpoint missing from metadata")
        return False

    try:
        async with httpx.AsyncClient(timeout=10) as client:
            resp = await client.post(
                token_endpoint,
                data={
                    "grant_type": "refresh_token",
                    "refresh_token": refresh_token,
                    "client_id": settings.oidc_client_id,
                    "client_secret": settings.oidc_client_secret.get_secret_value(),
                },
            )
    except httpx.HTTPError as exc:
        logger.warning("Token refresh request failed: %s", exc)
        return False

    if resp.status_code == 400:
        content_type = resp.headers.get("content-type", "")
        body = resp.json() if content_type.startswith("application/json") else {}
        error = body.get("error", "")
        if error == "invalid_grant":
            logger.info("Refresh token rejected (invalid_grant) for session %s", oidc_session.id)
            return False
        # Other 400 errors - treat as transient.
        logger.warning("Token refresh returned 400: %s", body)
        return False

    if not resp.is_success:
        logger.warning("Token refresh returned %s", resp.status_code)
        return False

    token_data = resp.json()
    new_access = token_data.get("access_token", "")
    new_refresh = token_data.get("refresh_token", refresh_token)  # Rotate if provided.
    new_id = token_data.get("id_token", "")
    expires_in = int(token_data.get("expires_in", 300))
    new_expires_at = datetime.now(UTC) + timedelta(seconds=expires_in)

    oidc_session.access_token_encrypted = encrypt_oidc_token(new_access, secret_key)
    oidc_session.refresh_token_encrypted = encrypt_oidc_token(new_refresh, secret_key)
    if new_id:
        oidc_session.id_token_encrypted = encrypt_oidc_token(new_id, secret_key)
    oidc_session.expires_at = new_expires_at

    await db_session.flush()
    logger.debug("Refreshed OIDC session %s, new expires_at=%s", oidc_session.id, new_expires_at)
    return True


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
        refresh_token = decrypt_oidc_token(
            oidc_session.refresh_token_encrypted,
            secret_key,
            ttl_seconds=_refresh_token_ttl(oidc_session),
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
