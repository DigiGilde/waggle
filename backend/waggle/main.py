"""FastAPI app factory."""

import os
from importlib.metadata import PackageNotFoundError
from importlib.metadata import version as _pkg_version
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from slowapi.errors import RateLimitExceeded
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
    mm_thread,
    outgoing_posts,
    reactions,
    settings_api,
    sync,
)
from .api.middleware import make_origin_middleware
from .config import get_settings
from .logging_config import configure_logging
from .sync_runner import lifespan

STATIC_DIR_ENV = "WAGGLE_STATIC_DIR"


def _resolve_version() -> str:
    # Version comes from installed package metadata (see pyproject.toml).
    try:
        return _pkg_version("waggle")
    except PackageNotFoundError:  # pragma: no cover
        return "0.0.0+unknown"


def create_app(*, enable_lifespan: bool = True) -> FastAPI:
    configure_logging()
    settings = get_settings()

    app = FastAPI(
        title="Waggle",
        version=_resolve_version(),
        lifespan=lifespan if enable_lifespan else None,
    )

    # Rate-limit handler. slowapi types its handler for its specific exception
    # class; starlette's stub demands the generic (Request, Exception) shape.
    # Wrap once here so the narrowing-cast lives in one place instead of
    # leaking into every callsite. add_exception_handler(RateLimitExceeded, ...)
    # guarantees that `exc` is in fact a RateLimitExceeded at runtime.
    from typing import cast

    from fastapi import Response
    from slowapi import _rate_limit_exceeded_handler

    async def _on_rate_limit(request: Request, exc: Exception) -> Response:
        return _rate_limit_exceeded_handler(request, cast(RateLimitExceeded, exc))

    app.state.limiter = auth.limiter
    app.add_exception_handler(RateLimitExceeded, _on_rate_limit)

    # Session middleware for authlib PKCE-state storage during the OIDC login
    # flow. Distinct from the post-auth `waggle_session` cookie - this one only
    # holds the transient PKCE verifier + state during the OAuth redirect round-
    # trip and expires after 10 minutes.
    from .crypto import oidc_state_signing_key

    app.add_middleware(
        SessionMiddleware,
        secret_key=oidc_state_signing_key(settings.secret_key.get_secret_value()).hex(),
        session_cookie="waggle_oidc_state",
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

    @app.get("/.well-known/security.txt", include_in_schema=False)
    async def security_txt() -> RedirectResponse:
        # Delegate to NCSC's security.txt - they run the CVD process for
        # Rijksoverheid, so duplicating their Contact/Policy/Expires here
        # would just risk drift.
        return RedirectResponse(
            url="https://www.ncsc.nl/.well-known/security.txt",
            status_code=301,
        )

    # API routers.
    app.include_router(health.router)
    app.include_router(auth.router)
    app.include_router(cards.router)
    app.include_router(accounts.router)
    app.include_router(settings_api.router)
    app.include_router(sync.router)
    app.include_router(mm_avatar.router)
    app.include_router(mm_thread.router)
    app.include_router(mentions.router)
    app.include_router(reactions.router)
    app.include_router(outgoing_posts.router)
    app.include_router(me.router)

    # Static frontend — only if WAGGLE_STATIC_DIR is set and exists.
    static_dir_path = os.environ.get(STATIC_DIR_ENV)
    if static_dir_path:
        static_dir = Path(static_dir_path)
        if static_dir.exists() and static_dir.is_dir():
            index_file = static_dir / "index.html"
            app.mount(
                "/assets",
                StaticFiles(directory=str(static_dir / "assets")),
                name="assets",
            )

            static_root = static_dir.resolve()

            @app.get("/{full_path:path}", include_in_schema=False)
            async def spa_fallback(full_path: str, request: Request):
                # Do not match API paths (already routed above); everything else → index.
                if full_path.startswith("api/"):
                    return JSONResponse(status_code=404, content={"error": "not found"})
                # Path traversal: resolve + check that target stays within static_root.
                try:
                    target = (static_root / full_path).resolve()
                    target.relative_to(static_root)
                except (ValueError, OSError):
                    return FileResponse(str(index_file))
                if target.is_file():
                    return FileResponse(str(target))
                return FileResponse(str(index_file))

    return app


app = create_app()
