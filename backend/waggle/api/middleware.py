"""Middleware: Origin validation for mutating verbs + security headers."""

import math
import time
import uuid
from collections.abc import Awaitable, Callable

import structlog
from fastapi import Request, Response
from fastapi.responses import JSONResponse
from sqlalchemy import update

from ..auth import ExpiredSessionError, InvalidSessionError, verify_session
from ..config import API_URL_PREFIX, get_settings
from ..db import session_scope
from ..models import OidcSession
from ..models.base import utcnow
from ..security_events import log_security_event
from .deps import _ip_hash

log = structlog.get_logger(__name__)

_LAST_SEEN_INTERVAL_SECONDS = 60.0
# Keyed by session id; bounded by the number of live sessions.
_last_seen_written: dict[str, float] = {}


def verified_session_payload(request: Request) -> dict | None:
    """The session-cookie payload when the HMAC verifies - no database hit."""
    settings = get_settings()
    cookie = request.cookies.get(settings.cookie_name)
    if not cookie:
        return None
    try:
        return verify_session(
            settings.secret_key.get_secret_value(),
            cookie,
            max_age=settings.cookie_max_age,
            secret_legacy=settings.secret_key_legacy.get_secret_value() or None,
        )
    except (ExpiredSessionError, InvalidSessionError):
        return None


async def _touch_session_last_seen(sid: str) -> None:
    now = time.monotonic()
    last = _last_seen_written.get(sid)
    if last is not None and now - last < _LAST_SEEN_INTERVAL_SECONDS:
        return
    _last_seen_written[sid] = now
    try:
        sid_uuid = uuid.UUID(sid)
    except ValueError:
        return
    try:
        async with session_scope() as s:
            await s.execute(
                update(OidcSession).where(OidcSession.id == sid_uuid).values(last_seen_at=utcnow())
            )
    except Exception:  # noqa: BLE001 - liveness marking must never break a request
        log.debug("last_seen_write_failed", sid=sid)


def make_request_context_middleware():
    """Bind a request id to structlog's contextvars for the request's duration.

    Every log line emitted while handling the request (structlog and stdlib
    alike, via merge_contextvars in the shared processor chain) carries the
    same request_id, method and path. The path deliberately excludes the query
    string: OAuth callbacks carry code/state there.

    Also emits the pod's own scrubbed request line for API paths (status,
    duration, pseudonymous user/session ids; health probes excepted) and marks
    session liveness on oidc_sessions at most once a minute.

    `origin` (the pseudonymous client address) is bound rather than passed
    around, so a security line raised inside a service carries it too.
    """

    async def request_context_middleware(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        structlog.contextvars.clear_contextvars()
        structlog.contextvars.bind_contextvars(
            request_id=uuid.uuid4().hex[:12],
            method=request.method,
            path=request.url.path,
            origin=_ip_hash(request, get_settings().secret_key.get_secret_value()),
        )
        started = time.perf_counter()
        try:
            response = await call_next(request)
            path = request.url.path
            if path.startswith(f"{API_URL_PREFIX}/") and path != f"{API_URL_PREFIX}/health":
                payload = verified_session_payload(request) or {}
                fields: dict[str, object] = {
                    "status": response.status_code,
                    "duration_ms": round((time.perf_counter() - started) * 1000),
                }
                user_id = payload.get("user_id")
                sid = payload.get("oidc_session_id")
                if user_id:
                    fields["user"] = user_id
                if sid:
                    fields["sid"] = sid
                log.info("request", **fields)
                if sid:
                    await _touch_session_last_seen(sid)
            return response
        finally:
            structlog.contextvars.clear_contextvars()

    return request_context_middleware


def make_rate_limit_headers_middleware(limiter):
    """Publish the caller's remaining budget on every rate-limited response.

    `Retry-After` turns a 429 into something a client can act on without
    parsing the prose in the body, and `X-RateLimit-Remaining` lets it slow
    down before being refused at all.

    Written here rather than switched on in slowapi (`headers_enabled=True`)
    because slowapi injects from inside the `@limiter.limit` wrapper, where the
    handler's return value is still a model, not a Response. It then reaches for
    a `response: Response` parameter on the handler and raises when there is
    none - so that flag would 500 every limited route that returns a model, and
    silently oblige the next one to add a parameter it has no other use for.
    A middleware sees the finished Response, and both paths pass through it:
    exception handlers run further in, so the 429 comes back out through here.
    """

    async def rate_limit_headers_middleware(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        response = await call_next(request)
        # Set by slowapi's check, before it raises - so it is present on a
        # refusal too. Absent entirely on a route that carries no limit.
        current_limit = getattr(request.state, "view_rate_limit", None)
        if current_limit is None:
            return response
        item, keys = current_limit
        reset_at, remaining = limiter.limiter.get_window_stats(item, *keys)
        response.headers["X-RateLimit-Limit"] = str(item.amount)
        response.headers["X-RateLimit-Remaining"] = str(remaining)
        response.headers["X-RateLimit-Reset"] = str(int(reset_at))
        if response.status_code == 429:
            # Rounded up: truncating 0.4s left to "0" invites an immediate
            # retry that is refused again.
            response.headers["Retry-After"] = str(max(0, math.ceil(reset_at - time.time())))
        return response

    return rate_limit_headers_middleware


MUTATING_METHODS = {"POST", "PUT", "PATCH", "DELETE"}

# Paths that are exempt from Origin-based CSRF validation because they are
# server-to-server endpoints (Keycloak calls these directly, no browser Origin).
CSRF_EXEMPT_PATHS = {f"{API_URL_PREFIX}/auth/backchannel-logout"}

CSP = (
    "default-src 'self'; "
    # blob: lets the composer show a URL.createObjectURL thumbnail of a just-picked
    # image before it is uploaded; the page can only display blobs it made itself.
    "img-src 'self' data: blob:; "
    "style-src 'self' 'unsafe-inline'; "
    "script-src 'self'; "
    # blob: frames the office-document preview: a PDF the page fetched itself.
    "frame-src 'self' blob:; "
    "frame-ancestors 'none'; "
    "base-uri 'self'; "
    "form-action 'self'"
)

# 2 years, matches the Forum Standaardisatie / internet.nl threshold.
# preload= is intentionally omitted: that requires registration with browser
# vendors and is overkill for a single-user app.
HSTS = "max-age=63072000; includeSubDomains"


def make_origin_middleware(allowed_origins: list[str], *, is_production: bool = False):
    allowed = set(allowed_origins)

    async def origin_middleware(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        is_mutating_api = request.method in MUTATING_METHODS and request.url.path.startswith(
            f"{API_URL_PREFIX}/"
        )
        # Defense-in-depth: Sec-Fetch-Site is set by modern browsers and NOT
        # spoofable from JavaScript (browser-controlled). Reject mutating
        # requests where the header explicitly says cross-site. Missing header
        # = older client, fall through to Origin-check.
        if request.method in MUTATING_METHODS and request.url.path not in CSRF_EXEMPT_PATHS:
            sec_fetch_site = request.headers.get("Sec-Fetch-Site")
            if sec_fetch_site == "cross-site":
                log_security_event(
                    "csrf_blocked",
                    obj=request.url.path,
                    result="refused",
                    reason="sec_fetch_site_cross_site",
                )
                return Response(status_code=403, content="Cross-site request rejected")
        # Server-to-server endpoints (e.g. Keycloak backchannel-logout) are
        # exempt - they have no browser session, so Origin-CSRF does not apply.
        if is_mutating_api and request.url.path not in CSRF_EXEMPT_PATHS:
            # Bearer-auth endpoints (browser extension) are not CSRF-vulnerable
            # because the cookie does not play a role - skip the Origin check.
            authz = request.headers.get("authorization", "")
            if not authz.lower().startswith("bearer "):
                origin = request.headers.get("origin")
                # Allow missing Origin on same-origin requests (curl, server-side).
                # Browsers always send Origin for fetch calls; missing = non-browser.
                if origin is not None and origin not in allowed:
                    log_security_event(
                        "csrf_blocked",
                        obj=request.url.path,
                        result="refused",
                        reason="origin_not_allowed",
                        rejected_origin=origin,
                    )
                    return JSONResponse(
                        status_code=403,
                        content={"error": f"origin '{origin}' not allowed"},
                    )
        response = await call_next(request)

        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        if is_production:
            response.headers.setdefault("Strict-Transport-Security", HSTS)

        # CSP + X-Frame-Options are HTML-only — they only matter to documents
        # the browser will render.
        content_type = response.headers.get("content-type", "")
        if "text/html" in content_type:
            response.headers.setdefault("Content-Security-Policy", CSP)
            response.headers.setdefault("X-Frame-Options", "DENY")

        # Authenticated API responses must not land in the browser's disk
        # cache; routes that cache deliberately (the byte-proxy) set their own.
        if request.url.path.startswith(f"{API_URL_PREFIX}/"):
            response.headers.setdefault("Cache-Control", "no-store")
        return response

    return origin_middleware
