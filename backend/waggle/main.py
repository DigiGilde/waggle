"""FastAPI app factory."""

import errno
import os
from importlib.metadata import PackageNotFoundError
from importlib.metadata import version as _pkg_version
from pathlib import Path

import structlog
from fastapi import APIRouter, FastAPI, Request, Response
from fastapi.exception_handlers import http_exception_handler
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from slowapi.errors import RateLimitExceeded
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.middleware.sessions import SessionMiddleware

from .api import (
    accounts,
    auth,
    cards,
    health,
    me,
    mentions,
    mm_avatar,
    mm_card_content,
    mm_channels,
    mm_compose,
    mm_context,
    mm_reactions,
    mm_reply,
    mm_search,
    mm_thread,
    mm_unread,
    outgoing_posts,
    planned_statuses,
    reactions,
    settings_api,
    sync,
)
from .api.docs import API_DESCRIPTION, OPENAPI_TAGS, OPENAPI_URL, register_docs
from .api.middleware import (
    make_origin_middleware,
    make_rate_limit_headers_middleware,
    make_request_context_middleware,
    verified_session_payload,
)
from .api.proxy_headers import TrustedHopsMiddleware
from .api.session_cookie import describe_session_cookie
from .config import API_URL_PREFIX, get_settings, register_dev_personas
from .integrations import set_client_factory
from .logging_config import configure_logging
from .security_events import log_security_event
from .sync_runner import lifespan
from .units import DEFAULT_MAX_REQUEST_BYTES, REQUEST_OVERHEAD_BYTES

STATIC_DIR_ENV = "WAGGLE_STATIC_DIR"

log = structlog.get_logger(__name__)

_REVALIDATE = {"Cache-Control": "no-cache"}


class _HashedAssets(StaticFiles):
    """Vite's /assets output is content-hashed, so a file never changes."""

    def file_response(self, *args, **kwargs) -> Response:
        response = super().file_response(*args, **kwargs)
        response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        return response


def _resolve_version() -> str:
    # Version comes from installed package metadata (see pyproject.toml).
    try:
        return _pkg_version("waggle")
    except PackageNotFoundError:  # pragma: no cover
        return "0.0.0+unknown"


def create_app(*, enable_lifespan: bool = True) -> FastAPI:
    configure_logging()
    settings = get_settings()

    # Hard production veto. Synthetic-auth is a passwordless dev fallback:
    # POST /api/auth/login mints a session for the auto-bootstrapped dev-user
    # with no credentials. A single misconfigured env var
    # (WAGGLE_DEV_SYNTHETIC_AUTH=1 on a production deployment) would otherwise
    # be a silent full auth bypass. Fail-fast at app construction so the
    # container cannot boot instead of serving a passwordless admin.
    if settings.environment == "production" and settings.dev_synthetic_auth:
        raise RuntimeError(
            "WAGGLE_DEV_SYNTHETIC_AUTH must not be enabled when "
            "WAGGLE_ENVIRONMENT=production (passwordless auth bypass)."
        )

    # Same fail-fast posture for the SSRF-guard relaxation: it is a
    # preview-only convenience and must never weaken the base_url check on a
    # production deployment.
    if settings.environment == "production" and settings.dev_allow_insecure_base_url:
        raise RuntimeError(
            "WAGGLE_DEV_ALLOW_INSECURE_BASE_URL must not be enabled when "
            "WAGGLE_ENVIRONMENT=production (SSRF guard bypass)."
        )

    # Same fail-fast posture for the MM mock: a dev/preview fake that must never
    # stand in for real Mattermost traffic on a production deployment.
    if settings.environment == "production" and settings.dev_mm_mock:
        raise RuntimeError(
            "WAGGLE_DEV_MM_MOCK must not be enabled when "
            "WAGGLE_ENVIRONMENT=production (all Mattermost traffic would be "
            "silently mocked)."
        )

    # Below the veto, or production would install the mock before failing.
    # The else is not dead: the factory is process-wide, so a second create_app
    # in one process inherits the first one's.
    if settings.dev_mm_mock:
        from devtools.mattermost_dev import install as install_mm_mock

        install_mm_mock()
    else:
        set_client_factory(None)

    # In production the redirect_uri and post-logout URLs must be absolute and
    # trusted. Without an explicit public_host, get_public_host() falls back to
    # the request Host header (client-controlled). Fail-fast when OIDC is
    # configured but public_host is not.
    if settings.environment == "production" and settings.oidc_issuer and not settings.public_host:
        raise RuntimeError(
            "WAGGLE_PUBLIC_HOST must be set when WAGGLE_ENVIRONMENT=production "
            "and OIDC is configured (redirect_uri must not depend on the Host header)."
        )

    app = FastAPI(
        title="Waggle",
        description=API_DESCRIPTION,
        version=_resolve_version(),
        lifespan=lifespan if enable_lifespan else None,
        openapi_tags=OPENAPI_TAGS,
        # No Swagger UI at all: its page needs an inline bootstrap script, which
        # `script-src 'self'` blocks, and its one advantage over ReDoc is a "Try
        # it out" button that needs a browser session cookie. FastAPI's own
        # ReDoc is off because register_docs mounts ours instead, on a path
        # under API_URL_PREFIX and with a CSP its search worker survives (docs.py).
        docs_url=None,
        redoc_url=None,
        openapi_url=OPENAPI_URL,
    )
    register_docs(app)
    # After the app, before the document: the scheme's cookie name follows the
    # environment, and the routes bound it at import time.
    describe_session_cookie(settings)

    # Rate-limit handler. slowapi types its handler for its specific exception
    # class; starlette's stub demands the generic (Request, Exception) shape.
    # Wrap once here so the narrowing-cast lives in one place instead of
    # leaking into every callsite. add_exception_handler(RateLimitExceeded, ...)
    # guarantees that `exc` is in fact a RateLimitExceeded at runtime.
    from typing import cast

    from fastapi import Response
    from slowapi import _rate_limit_exceeded_handler

    async def _on_rate_limit(request: Request, exc: Exception) -> Response:
        # Logged, never audited: a row per refusal would hand the flooder the
        # writes this limit denies.
        payload = verified_session_payload(request) or {}
        log_security_event(
            "rate_limit_exceeded",
            obj=request.url.path,
            result="refused",
            reason=cast(RateLimitExceeded, exc).detail,
            actor=payload.get("user_id"),
        )
        return _rate_limit_exceeded_handler(request, cast(RateLimitExceeded, exc))

    app.state.limiter = auth.limiter
    app.add_exception_handler(RateLimitExceeded, _on_rate_limit)

    # A full disk, answered with the 507 the disk-free guard in store_upload gives
    # instead of a 500.
    async def _on_disk_full(request: Request, exc: Exception) -> Response:
        if getattr(exc, "errno", None) != errno.ENOSPC:
            raise exc
        log.error("disk_full", path=request.url.path)
        return JSONResponse(
            status_code=507,
            content={"detail": outgoing_posts.DISK_FULL_DETAIL},
        )

    # The multipart body is spooled to disk before any handler runs, and FastAPI
    # turns whatever fails there into a 400 with the original error as its cause.
    async def _on_http_exception(request: Request, exc: Exception) -> Response:
        if getattr(exc.__cause__, "errno", None) == errno.ENOSPC:
            return await _on_disk_full(request, cast(OSError, exc.__cause__))
        return await http_exception_handler(request, cast(StarletteHTTPException, exc))

    app.add_exception_handler(StarletteHTTPException, _on_http_exception)
    app.add_exception_handler(OSError, _on_disk_full)

    # Session middleware for authlib PKCE-state storage during the OIDC login
    # flow. Distinct from the post-auth session cookie - this one only holds the
    # transient PKCE verifier + state during the OAuth redirect round-trip and
    # expires after 10 minutes. It carries `__Host-` too: a planted state and
    # verifier is login CSRF. SessionMiddleware meets the prefix's other two
    # preconditions already - Path=/ by default, and it never sets Domain.
    from .crypto import oidc_state_signing_key

    app.add_middleware(
        SessionMiddleware,
        secret_key=oidc_state_signing_key(settings.secret_key.get_secret_value()).hex(),
        session_cookie=settings.oidc_state_cookie_name,
        max_age=600,
        same_site="lax",
        https_only=settings.cookie_secure,
    )

    # RFC 9457 problem+json for /api/me/* errors (Problem + 422-prefix).
    from .api.problems import register_problem_handlers

    register_problem_handlers(app)

    # CORS in dev (frontend on :5173 → backend on :8000).
    if settings.environment == "development":
        app.add_middleware(
            CORSMiddleware,
            allow_origins=settings.allowed_origins_list,
            allow_credentials=True,
            allow_methods=["*"],
            allow_headers=["*"],
        )

    # Origin middleware (CSRF protection for mutating verbs) + security headers.
    app.add_middleware(
        BaseHTTPMiddleware,
        dispatch=make_origin_middleware(
            settings.allowed_origins_list,
            is_production=settings.environment == "production",
        ),
    )

    app.add_middleware(
        BaseHTTPMiddleware, dispatch=make_rate_limit_headers_middleware(auth.limiter)
    )

    # Added last = outermost: the request_id is bound before any other
    # middleware logs, so every line of a request carries it.
    app.add_middleware(BaseHTTPMiddleware, dispatch=make_request_context_middleware())

    # Outside even that: the request context hashes the client address.
    app.add_middleware(TrustedHopsMiddleware, trusted_hops=settings.trusted_proxy_hops)

    @app.get("/.well-known/security.txt", include_in_schema=False)
    async def security_txt() -> RedirectResponse:
        # Delegate to NCSC's security.txt - they run the CVD process for
        # Rijksoverheid, so duplicating their Contact/Policy/Expires here
        # would just risk drift.
        return RedirectResponse(
            url="https://www.ncsc.nl/.well-known/security.txt",
            status_code=301,
        )

    # API routers. This parent is the only place the prefix is applied; each
    # router below knows its own path from the prefix onwards and nothing else.
    #
    # The size limit sits here rather than on the app, where it would wrap the
    # middleware and its 413 would miss the security headers and the request log.
    api = APIRouter(prefix=API_URL_PREFIX, max_body_size=DEFAULT_MAX_REQUEST_BYTES)
    api.include_router(health.router)
    # /api/config exists only to drive the dev-login button. It is mounted
    # only when synthetic-auth is enabled, so in production the endpoint is
    # absent (404) rather than a permanent unauthenticated surface returning
    # an invariant false - mirroring how POST /api/auth/login is invisible in
    # prod. The frontend fail-closes on the 404.
    #
    # The route and the switcher personas both come from `devtools`, which the
    # container image does not copy, behind a flag create_app vetoes above.
    if settings.dev_synthetic_auth:
        from devtools import config_api, dev_auth_api, dev_settings_api
        from devtools.synthetic_users import DEV_SYNTHETIC_USERS

        register_dev_personas(DEV_SYNTHETIC_USERS)
        api.include_router(config_api.router)
    api.include_router(auth.router)
    if settings.dev_synthetic_auth:
        api.include_router(dev_auth_api.router)
        api.include_router(dev_settings_api.router)
    api.include_router(cards.router)
    api.include_router(cards.reply_router)
    api.include_router(accounts.router)
    api.include_router(settings_api.router)
    api.include_router(sync.router)
    api.include_router(mm_avatar.router)
    api.include_router(mm_card_content.router)
    api.include_router(mm_compose.router)
    api.include_router(mm_thread.router)
    api.include_router(mm_context.router)
    api.include_router(mm_channels.router)
    api.include_router(mm_search.router)
    api.include_router(mm_unread.router)
    api.include_router(mm_reply.router)
    api.include_router(mm_reply.draft_router)
    api.include_router(mm_reactions.router)
    api.include_router(mentions.router)
    api.include_router(reactions.router)
    api.include_router(outgoing_posts.router)
    api.include_router(
        outgoing_posts.upload_router,
        max_body_size=settings.absolute_max_upload_bytes + REQUEST_OVERHEAD_BYTES,
    )
    api.include_router(planned_statuses.router)
    api.include_router(me.router)
    app.include_router(api)

    # Static frontend — only if WAGGLE_STATIC_DIR is set and exists.
    static_dir_path = os.environ.get(STATIC_DIR_ENV)
    if static_dir_path:
        static_dir = Path(static_dir_path)
        if static_dir.exists() and static_dir.is_dir():
            index_file = static_dir / "index.html"
            app.mount(
                "/assets",
                _HashedAssets(directory=str(static_dir / "assets")),
                name="assets",
            )

            static_root = static_dir.resolve()

            @app.get("/{full_path:path}", include_in_schema=False)
            async def spa_fallback(full_path: str, request: Request):
                # Do not match API paths (already routed above); everything else → index.
                if request.url.path.startswith(f"{API_URL_PREFIX}/"):
                    return JSONResponse(status_code=404, content={"error": "not found"})
                # Path traversal: resolve + check that target stays within static_root.
                try:
                    target = (static_root / full_path).resolve()
                    target.relative_to(static_root)
                except (ValueError, OSError):
                    return FileResponse(str(index_file), headers=_REVALIDATE)
                if target.is_file():
                    return FileResponse(str(target), headers=_REVALIDATE)
                return FileResponse(str(index_file), headers=_REVALIDATE)

    return app


app = create_app()
