"""Middleware: Origin validation for mutating verbs + security headers."""

import logging
import math
import time
import uuid
from collections.abc import Awaitable, Callable

import structlog
from fastapi import Request, Response
from fastapi.responses import JSONResponse

from ..config import API_URL_PREFIX

logger = logging.getLogger(__name__)


def make_request_context_middleware():
    """Bind a request id to structlog's contextvars for the request's duration.

    Every log line emitted while handling the request (structlog and stdlib
    alike, via merge_contextvars in the shared processor chain) carries the
    same request_id, method and path. The path deliberately excludes the query
    string: OAuth callbacks carry code/state there.
    """

    async def request_context_middleware(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        structlog.contextvars.clear_contextvars()
        structlog.contextvars.bind_contextvars(
            request_id=uuid.uuid4().hex[:12],
            method=request.method,
            path=request.url.path,
        )
        try:
            return await call_next(request)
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
                logger.info(
                    "Blocked mutating request with Sec-Fetch-Site=cross-site (path=%s)",
                    request.url.path,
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
        return response

    return origin_middleware
