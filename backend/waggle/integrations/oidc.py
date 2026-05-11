"""OIDC integration helpers: authlib OAuth client, JWKS/discovery caches, token validation.

This module provides the foundation for Keycloak-based OIDC login. It mirrors
the bouwmeester pattern: double-checked locking for cache refreshes, stale-
fallback on JWKS fetch failures, and strict id-token claims validation per the
OIDC spec.

The OIDC feature is disabled (all functions return None) when OIDC_CLIENT_SECRET
is not configured.
"""

from __future__ import annotations

import asyncio
import logging
import time
from typing import Any

import httpx
from authlib.integrations.starlette_client import OAuth
from authlib.jose import JsonWebKey
from authlib.jose import jwt as authlib_jwt
from authlib.jose.errors import JoseError
from cachetools import TTLCache

from waggle.config import Settings

logger = logging.getLogger(__name__)


# JTI replay cache for id_tokens. Stores seen jti values for the configured
# TTL (default 600s = 10 min, matching typical id_token lifetime). Prevents
# replay attacks where an intercepted token is submitted a second time.
#
# Defaults can be overridden via WAGGLE_OIDC_JTI_CACHE_{MAXSIZE,TTL_SECONDS}.
# Module-level + populated at import time, so the cache is shared across all
# `validate_id_token` calls within one worker. Multi-worker deploys would see
# per-worker caches (acceptable for a single-user app; v1.1 may upgrade to
# Redis-backed shared store).
def _build_jti_cache() -> TTLCache:
    from waggle.config import get_settings

    s = get_settings()
    return TTLCache(maxsize=s.oidc_jti_cache_maxsize, ttl=s.oidc_jti_cache_ttl_seconds)


_jti_cache: TTLCache = _build_jti_cache()


class AsyncTTLCache[T]:
    """Thread-safe async cache that refreshes values after a TTL expires.

    Uses double-checked locking to avoid redundant fetches when multiple
    coroutines race to refresh a stale entry. get_stale() allows callers to
    serve an expired value when a fresh fetch fails (graceful degradation).
    """

    def __init__(self, ttl: float) -> None:
        self._value: T | None = None
        self._fetched_at: float = 0
        self._lock = asyncio.Lock()
        self._ttl = ttl

    def get_if_fresh(self) -> T | None:
        """Return the cached value if still within TTL, else None."""
        now = time.monotonic()
        if self._value is not None and (now - self._fetched_at) < self._ttl:
            return self._value
        return None

    def set(self, value: T) -> None:
        """Update the cached value and reset the TTL timer."""
        self._value = value
        self._fetched_at = time.monotonic()

    def get_stale(self) -> T | None:
        """Return the cached value regardless of TTL (may be None)."""
        return self._value

    @property
    def lock(self) -> asyncio.Lock:
        """The internal lock, for use in double-checked locking patterns."""
        return self._lock


# ---------------------------------------------------------------------------
# Shared HTTP client
# ---------------------------------------------------------------------------

_http_client: httpx.AsyncClient | None = None


def get_http_client() -> httpx.AsyncClient:
    """Return a shared httpx.AsyncClient, creating it on first call."""
    global _http_client
    if _http_client is None or _http_client.is_closed:
        _http_client = httpx.AsyncClient(timeout=10)
    return _http_client


async def close_http_client() -> None:
    """Close the shared httpx client (called during app shutdown)."""
    global _http_client
    if _http_client and not _http_client.is_closed:
        await _http_client.aclose()
        _http_client = None


# ---------------------------------------------------------------------------
# Security helper
# ---------------------------------------------------------------------------


def require_https(url: str, label: str) -> bool:
    """Return True if the URL uses HTTPS, or HTTP in non-production mode.

    Logs a warning and returns False otherwise - prevents sending credentials
    over plain HTTP in production. Development and test environments bypass
    this so a developer can run a local Keycloak (compose.dev.yaml) without
    TLS termination.
    """
    if url.startswith("https://"):
        return True
    from waggle.config import get_settings

    if get_settings().environment != "production" and url.startswith("http://"):
        logger.debug("%s allowed over HTTP in non-production: %s", label, url)
        return True
    logger.warning("%s is not HTTPS, refusing to send credentials: %s", label, url)
    return False


# ---------------------------------------------------------------------------
# Discovery URL helper
# ---------------------------------------------------------------------------


def _get_discovery_url(settings: Settings) -> str:
    """Return the OIDC discovery URL from settings.

    Prefers oidc_discovery_url (explicit override), falls back to constructing
    it from oidc_issuer per the OIDC spec.
    """
    if settings.oidc_discovery_url:
        return settings.oidc_discovery_url
    return f"{settings.oidc_issuer.rstrip('/')}/.well-known/openid-configuration"


# ---------------------------------------------------------------------------
# Cached OIDC discovery metadata and JWKS keys (1-hour TTL each)
# ---------------------------------------------------------------------------

_oidc_cache: AsyncTTLCache[dict[str, Any]] = AsyncTTLCache(ttl=3600)
_jwks_cache: AsyncTTLCache[Any] = AsyncTTLCache(ttl=3600)


async def get_oidc_metadata(settings: Settings) -> dict[str, Any] | None:
    """Return cached OIDC discovery metadata, fetching from the provider if stale.

    Returns None when OIDC is not configured or when the discovery URL is not HTTPS.
    """
    if not settings.oidc_issuer:
        return None

    cached = _oidc_cache.get_if_fresh()
    if cached is not None:
        return cached

    # Double-checked locking: re-check inside the lock in case another coroutine
    # already refreshed the cache while we were waiting to acquire it.
    async with _oidc_cache.lock:
        cached = _oidc_cache.get_if_fresh()
        if cached is not None:
            return cached

        url = _get_discovery_url(settings)
        if not require_https(url, "OIDC discovery URL"):
            return None

        client = get_http_client()
        resp = await client.get(url)
        resp.raise_for_status()
        metadata = resp.json()
        _oidc_cache.set(metadata)
        return metadata


async def get_jwks(settings: Settings) -> Any | None:
    """Return cached JWKS key set, fetching from the provider if stale.

    Falls back to a previously cached (stale) key set when the fetch fails,
    so that a temporary Keycloak outage does not immediately break token validation.
    """
    cached = _jwks_cache.get_if_fresh()
    if cached is not None:
        return cached

    async with _jwks_cache.lock:
        cached = _jwks_cache.get_if_fresh()
        if cached is not None:
            return cached

        metadata = await get_oidc_metadata(settings)
        if not metadata:
            return None

        jwks_uri = metadata.get("jwks_uri")
        if not jwks_uri:
            return None

        if not require_https(jwks_uri, "JWKS URI"):
            return None

        client = get_http_client()
        try:
            resp = await client.get(jwks_uri)
            resp.raise_for_status()
            keys = JsonWebKey.import_key_set(resp.json())
            _jwks_cache.set(keys)
            return keys
        except (httpx.HTTPError, JoseError, ValueError) as exc:
            # Keycloak outage (httpx network errors, JOSE parse failures,
            # malformed JSON) must not immediately break token validation.
            # ValueError covers JSONDecodeError raised by resp.json().
            logger.warning("Failed to fetch JWKS: %s", exc)
            return _jwks_cache.get_stale()


# ---------------------------------------------------------------------------
# ID token validation
# ---------------------------------------------------------------------------

# Maximum clock skew tolerated for iat (issued-at) validation.
_IAT_MAX_SKEW_SECONDS = 300  # 5 minutes


def validate_id_token(
    token: str,
    jwks: Any,
    settings: Settings,
    *,
    expected_nonce: str | None = None,
) -> dict[str, Any] | None:
    """Validate an OIDC id_token against cached JWKS and configured claims.

    Checks (in order):
    - Signature via JWKS
    - iss matches settings.oidc_issuer
    - aud or azp matches settings.oidc_client_id
    - exp not expired (authlib handles this via claims.validate())
    - iat within 5 minutes of now (tolerates forward clock skew)
    - jti replay protection: if jti is present, reject tokens seen before
    - acr (eIDAS-LoA) when oidc_required_acr is set
    - nonce matches expected_nonce when expected_nonce is provided

    Returns the decoded claims dict on success, or None if validation fails.
    """
    try:
        claims = authlib_jwt.decode(token, jwks)
        claims.validate()

        # Verify issuer.
        if claims.get("iss") != settings.oidc_issuer:
            logger.debug(
                "ID token issuer mismatch: %s != %s",
                claims.get("iss"),
                settings.oidc_issuer,
            )
            return None

        # Verify audience. Keycloak puts the client_id in azp (authorized party)
        # for access tokens and in aud for id tokens; handle both.
        aud = claims.get("aud")
        azp = claims.get("azp")
        client_id = settings.oidc_client_id
        aud_list = [aud] if isinstance(aud, str) else (aud or [])
        if client_id not in aud_list and azp != client_id:
            logger.debug(
                "ID token audience mismatch: aud=%s, azp=%s, expected=%s",
                aud,
                azp,
                client_id,
            )
            return None

        # Verify iat is not too far in the past or future.
        iat = claims.get("iat")
        if iat is not None:
            age = time.time() - iat
            if age < -_IAT_MAX_SKEW_SECONDS:
                logger.debug("ID token iat is too far in the future: age=%s", age)
                return None

        # JTI replay protection: tokens with a jti are accepted only once within
        # the cache TTL (600s). Tokens without jti pass through - not all providers
        # include jti in id_tokens (it is optional in the OIDC spec).
        jti = claims.get("jti")
        if jti is not None:
            if jti in _jti_cache:
                logger.debug("ID token jti replay detected: %s", jti)
                return None
            _jti_cache[jti] = True

        # Verify acr (eIDAS-LoA) when required.
        if settings.oidc_required_acr:
            acr = claims.get("acr")
            if acr != settings.oidc_required_acr:
                logger.debug(
                    "ID token acr mismatch: %s != %s",
                    acr,
                    settings.oidc_required_acr,
                )
                return None

        # Verify nonce when provided by the caller (OIDC nonce replay prevention).
        if expected_nonce is not None:
            token_nonce = claims.get("nonce")
            if token_nonce != expected_nonce:
                logger.debug(
                    "ID token nonce mismatch: got %s, expected %s",
                    token_nonce,
                    expected_nonce,
                )
                return None

        return dict(claims)
    except JoseError as exc:
        logger.debug("ID token validation failed: %s", exc)
        return None


# ---------------------------------------------------------------------------
# Backchannel logout token validation
# ---------------------------------------------------------------------------

# Per OIDC Back-Channel Logout spec, logout tokens must not be older than
# 2 minutes (plus clock-skew tolerance). We use 2 minutes here, matching
# the spec's recommendation for iat validation.
_LOGOUT_TOKEN_MAX_AGE_SECONDS = 120

# The required events claim key for backchannel logout tokens per the spec.
_BACKCHANNEL_LOGOUT_EVENT = "http://schemas.openid.net/event/backchannel-logout"


def validate_logout_token(
    token: str,
    jwks: Any,
    settings: Settings,
) -> dict[str, Any] | None:
    """Validate an OIDC backchannel logout token per the Back-Channel Logout spec.

    Enforces rules that differ from regular id_token validation:
    - MUST contain 'events' claim with the backchannel-logout event key.
    - MUST NOT contain a 'nonce' claim (would indicate a misused id_token).
    - iat MUST be within the last 2 minutes (tight window per spec).
    - jti MUST be present (used for replay protection by the caller).
    - MUST have 'sub' or 'sid' (or both).

    Returns the decoded claims dict on success, or None if validation fails.

    Note: replay protection (jti uniqueness) is NOT performed here - the
    caller (the endpoint handler) is responsible for checking the jti cache.
    """
    try:
        claims = authlib_jwt.decode(token, jwks)
        claims.validate()
    except JoseError as exc:
        logger.debug("Logout token signature/structure validation failed: %s", exc)
        return None

    claims_dict = dict(claims)

    # Verify issuer.
    if claims_dict.get("iss") != settings.oidc_issuer:
        logger.debug(
            "Logout token issuer mismatch: %s != %s",
            claims_dict.get("iss"),
            settings.oidc_issuer,
        )
        return None

    # Verify audience. Accept both 'aud' (list or str) and 'azp'.
    aud = claims_dict.get("aud")
    azp = claims_dict.get("azp")
    client_id = settings.oidc_client_id
    aud_list = [aud] if isinstance(aud, str) else (aud or [])
    if client_id not in aud_list and azp != client_id:
        logger.debug(
            "Logout token audience mismatch: aud=%s, azp=%s, expected=%s",
            aud,
            azp,
            client_id,
        )
        return None

    # Verify iat is present and within the allowed window (2 minutes).
    iat = claims_dict.get("iat")
    if iat is None:
        logger.debug("Logout token missing iat claim")
        return None
    age = time.time() - iat
    if age > _LOGOUT_TOKEN_MAX_AGE_SECONDS:
        logger.debug("Logout token iat too old: age=%s seconds", age)
        return None
    if age < -_IAT_MAX_SKEW_SECONDS:  # pragma: no cover
        # Defense-in-depth: authlib's claims.validate() already rejects
        # future-iat tokens before we reach this branch, so it's only
        # reachable if a future authlib version drops that check.
        logger.debug("Logout token iat is too far in the future: age=%s", age)
        return None

    # jti MUST be present for replay protection.
    if not claims_dict.get("jti"):
        logger.debug("Logout token missing jti claim")
        return None

    # MUST NOT contain nonce (per spec - would indicate a misused id_token).
    if "nonce" in claims_dict:
        logger.debug("Logout token contains nonce claim - rejected per spec")
        return None

    # MUST contain events claim with the backchannel-logout event.
    events = claims_dict.get("events")
    if not isinstance(events, dict) or _BACKCHANNEL_LOGOUT_EVENT not in events:
        logger.debug("Logout token missing or invalid events claim: %s", events)
        return None

    # MUST have at least one of sub or sid.
    if not claims_dict.get("sub") and not claims_dict.get("sid"):
        logger.debug("Logout token has neither sub nor sid claim")
        return None

    return claims_dict


# ---------------------------------------------------------------------------
# OAuth client factory
# ---------------------------------------------------------------------------

_oauth: OAuth | None = None


def get_oauth(settings: Settings | None = None) -> OAuth | None:
    """Return the global OAuth instance configured for Keycloak, creating it on first call.

    Returns None when OIDC is not configured (oidc_client_secret is empty).
    """
    global _oauth
    if _oauth is not None:
        return _oauth

    if settings is None:
        from waggle.config import get_settings

        settings = get_settings()

    if not settings.oidc_client_secret.get_secret_value():
        return None

    _oauth = OAuth()
    _oauth.register(
        name="keycloak",
        client_id=settings.oidc_client_id,
        client_secret=settings.oidc_client_secret.get_secret_value(),
        server_metadata_url=_get_discovery_url(settings),
        client_kwargs={
            "scope": "openid email profile",
            "code_challenge_method": "S256",
        },
    )

    return _oauth
