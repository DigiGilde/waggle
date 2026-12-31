"""Mattermost avatar and file proxy.

Proxies avatars/files via the linked MM token so the frontend never has to.
"""

from __future__ import annotations

import asyncio
import re
import uuid
from collections.abc import Callable, Coroutine
from dataclasses import dataclass
from time import monotonic
from typing import Annotated, Any
from urllib.parse import quote, unquote

import httpx
import structlog
from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from slowapi.errors import RateLimitExceeded
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.exceptions import HTTPException as StarletteHTTPException

from ..config import API_URL_PREFIX, Settings
from ..crypto import decrypt_token
from ..integrations.mattermost import MattermostError, MattermostTokenInvalidError
from ..mm_ids import MM_ID_PATTERN
from ..models import ConnectedAccount, User
from ..schemas.emoji import CustomEmoji
from ..security import mm_api_base_url, validate_base_url_safe
from ..services import document_preview
from .auth import limiter
from .deps import (
    db_session,
    mm_account_or_404,
    mm_client_for_account,
    require_user,
    settings_dep,
)
from .mm_shared import map_mm_errors
from .problems import PROBLEM_BASE, Problem
from .rate_limits import RATE_LIMITED

log = structlog.get_logger(__name__)

router = APIRouter(prefix="/mm", tags=["mattermost"])

MmIdPath = Annotated[str, Path(pattern=MM_ID_PATTERN)]

_AVATAR_CACHE_SECONDS = 86400
# MM file ids are immutable so staleness is no concern; the hour is a privacy
# ceiling (shared-workstation disk cache), not a freshness one.
_FILE_CACHE_SECONDS = 3600
# Custom emoji change rarely (user-confirmed); a long private cache is fine.
_EMOJI_CACHE_SECONDS = 604800  # 7 days
# The placeholder is the exception: short, so a fixed emoji appears soon.
_EMOJI_PLACEHOLDER_CACHE_SECONDS = 60
_EMOJI_NAME_RE = re.compile(r"^[A-Za-z0-9_+-]{1,64}$")

# 1x1 transparent PNG, for an emoji whose bytes are not a raster image. An
# invisible emoji beats an error in running text - it has no initials to fall
# back to, unlike an avatar, which is why the avatar route refuses instead.
_TRANSPARENT_PNG = bytes.fromhex(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4"
    "890000000d49444154789c63000100000005000100"
    "0d0a2db40000000049454e44ae426082"
)

_RASTER_IMAGE_MIMES = frozenset({"image/png", "image/jpeg", "image/gif", "image/webp"})

# An avatar is decorative and nldd-avatar falls back to initials, so it may not
# hold a worker as long as a file download may.
_AVATAR_TIMEOUT_SECONDS = 3.0

# A page holds one avatar request per distinct author, so an unreachable server
# costs that many upstream calls, each able to hang for the whole timeout.
# Remembering a failing server briefly makes the rest answer without a call.
# Keyed per server: a per-user key would not protect a page full of authors.
_SERVER_FAILURE_TTL_SECONDS = 60.0
_FAILING_SERVERS: dict[str, float] = {}


def reset_avatar_failure_cache() -> None:
    """Drop the remembered outages. Tests share the process and would otherwise
    inherit each other's."""
    _FAILING_SERVERS.clear()


def _server_is_failing(base_url: str) -> bool:
    until = _FAILING_SERVERS.get(base_url)
    if until is None:
        return False
    if monotonic() >= until:
        del _FAILING_SERVERS[base_url]
        return False
    return True


def _remember_server_failure(base_url: str) -> None:
    _FAILING_SERVERS[base_url] = monotonic() + _SERVER_FAILURE_TTL_SECONDS


_INLINE_MIMES = frozenset(
    {
        "image/png",
        "image/jpeg",
        "image/gif",
        "image/webp",
        "application/pdf",
        "text/plain",
    }
)

_CONTROL_CHARS_RE = re.compile(r"[\x00-\x1f\x7f]")

# Strict CSP for HTML previews: a self-contained report renders, but every
# network channel is closed (default-src 'none'; img/font only data:) and
# `sandbox allow-scripts` forces an opaque origin even on direct navigation,
# so the report can never reach the Waggle session.
_HTML_PREVIEW_CSP = (
    "default-src 'none'; "
    "script-src 'unsafe-inline'; "
    "style-src 'unsafe-inline'; "
    "img-src data:; "
    "font-src data:; "
    "media-src data:; "
    "base-uri 'none'; "
    "form-action 'none'; "
    # Only our own app may frame the preview (it lives in a sandboxed iframe).
    "frame-ancestors 'self'; "
    "sandbox allow-scripts"
)


def _mm_endpoint(account: ConnectedAccount, settings: Settings) -> tuple[str, str]:
    """(base_url, decrypted_token) for an already-resolved MM account."""
    base_url = mm_api_base_url(account.base_url) if account.base_url else ""
    if not base_url:
        raise HTTPException(status_code=500, detail="base_url missing")
    try:
        validate_base_url_safe(base_url)
    except ValueError as exc:
        # Defense-in-depth: do not echo the URL back in the response.
        raise HTTPException(status_code=500, detail="base_url invalid") from exc
    token = decrypt_token(account.token_encrypted, settings.secret_key.get_secret_value())
    return base_url, token


async def _require_mm_account(
    session: AsyncSession, settings: Settings, user_id: uuid.UUID, account_id: uuid.UUID
) -> tuple[str, str]:
    """The same pair for a route that has only the account id.

    account_id scopes the proxy to one server-instance so a multi-server
    user always fetches avatars/files via the right token.
    """
    return _mm_endpoint(await mm_account_or_404(session, user_id, account_id), settings)


def _make_http_client(base_url: str, token: str, timeout: float) -> httpx.AsyncClient:
    """Build the upstream httpx client. Tests monkeypatch this to inject MockTransport."""
    return httpx.AsyncClient(
        base_url=base_url.rstrip("/"),
        headers={"Authorization": f"Bearer {token}"},
        timeout=timeout,
    )


def _sanitize_filename(name: str | None) -> str:
    if not name:
        return "download"
    cleaned = name.replace("/", "_").replace("\\", "_").replace("\x00", "")
    cleaned = _CONTROL_CHARS_RE.sub("", cleaned)
    cleaned = cleaned.strip()
    # Reject all-dot names (".", "..") — they would be valid path components.
    if not cleaned or set(cleaned) <= {"."}:
        return "download"
    if len(cleaned) > 255:
        cleaned = cleaned[:255]
    return cleaned


def _ascii_fallback_filename(name: str) -> str:
    encoded = name.encode("ascii", errors="replace").decode("ascii")
    # ?-substituted chars + quotes/backslashes break the legacy quoted-string.
    return encoded.replace("?", "_").replace('"', "_").replace("\\", "_")


def _is_inline_media(mime: str) -> bool:
    return mime.startswith(("video/", "audio/"))


def _content_disposition(mime: str, filename: str | None, *, force_attachment: bool = False) -> str:
    inline = not force_attachment and (mime in _INLINE_MIMES or _is_inline_media(mime))
    disposition = "inline" if inline else "attachment"
    # Carry the filename even when inline so the browser's built-in viewer
    # (PDF, video) shows the real name instead of the file_id from the URL.
    if inline and not filename:
        return "inline"
    safe = _sanitize_filename(filename)
    ascii_name = _ascii_fallback_filename(safe)
    quoted = quote(safe, safe="")
    return f"{disposition}; filename=\"{ascii_name}\"; filename*=UTF-8''{quoted}"


def _extract_upstream_filename(headers: httpx.Headers) -> str | None:
    raw = headers.get("content-disposition", "")
    if not raw:
        return None
    # Prefer RFC 5987 filename*= when present. unquote uses errors="replace"
    # by default, so it never raises on malformed input.
    m = re.search(r"filename\*\s*=\s*[^']*''([^;]+)", raw)
    if m:
        return unquote(m.group(1).strip())
    m = re.search(r'filename\s*=\s*"([^"]+)"', raw)
    if m:
        return m.group(1)
    m = re.search(r"filename\s*=\s*([^;]+)", raw)
    if m:
        return m.group(1).strip()
    return None


@router.get("/avatar/{user_id}")
async def mm_avatar(
    user_id: str,
    account_id: uuid.UUID,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
    settings: Annotated[Settings, Depends(settings_dep)],
    v: Annotated[str | None, Query()] = None,
) -> Response:
    """A Mattermost user's avatar image, fetched with the stored token.

    `account_id` says which linked server to ask. `v` is a cache-buster only -
    pass the `avatar_version` that came with the user and the browser will
    refetch when the picture changes; it is never forwarded upstream.

    Answers the image bytes with a private one-day cache. A user without a
    picture needs no handling here: Mattermost generates an initials avatar for
    them (`GetDefaultProfileImage`), so the reply is a normal PNG.

    400 on a malformed id, 401 when the linked token no longer works, 404 when
    Mattermost does not know the user, 502 when Mattermost fails or answers with
    something that is not an image.
    """
    # Restrict user_id to alphanumerics to prevent URL injection upstream.
    if not user_id.isalnum() or len(user_id) > 32:
        raise HTTPException(status_code=400, detail="invalid user_id")

    # `v` is a client-side cache-buster only (the MM avatar version). We never
    # forward it upstream, but validate it strictly so a bogus value cannot be
    # used to poison the browser/proxy cache with arbitrary URLs. An empty
    # string (records synced before the version field -> frontend sends `?v=`)
    # is treated like an absent `v`: no cache-buster, not a 400.
    if v and (not v.isdigit() or len(v) > 16):
        raise HTTPException(status_code=400, detail="invalid v")

    base_url, token = await _require_mm_account(session, settings, user.id, account_id)

    if _server_is_failing(base_url):
        raise HTTPException(status_code=502, detail="mattermost unreachable")

    try:
        async with _make_http_client(base_url, token, _AVATAR_TIMEOUT_SECONDS) as client:
            r = await client.get(f"/users/{user_id}/image")
            if r.status_code == 401:
                raise HTTPException(status_code=401, detail="token invalid")
            if r.status_code == 404:
                raise HTTPException(status_code=404, detail="user not found")
            r.raise_for_status()
    except HTTPException:
        raise
    except httpx.HTTPStatusError as exc:
        # Only a 5xx says the server itself is in trouble. A 403 is about
        # permissions and must not silence every other avatar for a minute.
        if exc.response.status_code >= 500:
            _remember_server_failure(base_url)
        # Do not echo the upstream body - see upload_file for the rationale.
        raise HTTPException(status_code=502, detail="mattermost error") from None
    except httpx.RequestError:
        _remember_server_failure(base_url)
        raise HTTPException(status_code=502, detail="mattermost unreachable") from None

    content_type = r.headers.get("content-type", "image/png").split(";")[0].strip().lower()
    if content_type not in _RASTER_IMAGE_MIMES:
        # api4/user.go sets image/png unconditionally on this route, so anything
        # else means something between us and Mattermost answered - an SSO wall,
        # a gateway page. Treated as a failing server for the same reason a
        # transport error is: it is in front of every avatar, not this one.
        _remember_server_failure(base_url)
        raise HTTPException(status_code=502, detail="mattermost error")

    return Response(
        content=r.content,
        media_type=content_type,
        headers={
            "Cache-Control": f"private, max-age={_AVATAR_CACHE_SECONDS}",
        },
    )


@router.get("/team-image/{team_id}", responses=RATE_LIMITED)
@limiter.limit("60/minute")
async def mm_team_image(
    request: Request,
    team_id: MmIdPath,
    account_id: uuid.UUID,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> Response:
    """A Mattermost team's icon, fetched with the stored token.

    Same shape as the avatar route, one upstream path along: `account_id` says
    which linked server to ask, and the bytes come back with a private one-day
    cache. The team is checked against the caller's own memberships first, the
    way the triage endpoint checks a team scope - a team icon is not public.

    Unlike a user, a team without an icon gets no generated image from
    Mattermost: the upstream answers 404 and so does this. That is the normal
    case rather than an error, and it has to stay an error *status* - a
    placeholder image would load, and `nldd-avatar` only falls back to initials
    when its `src` fails.

    401 when the linked token no longer works, 404 when you are not in the team
    or it has no icon, 422 on an id that is not a Mattermost id, 502 when
    Mattermost fails or answers with something that is not an image.

    Rate limit: 60/minute.
    """
    account = await mm_account_or_404(session, user.id, account_id)
    async with map_mm_errors():
        mm_client = mm_client_for_account(account, settings)
        if team_id not in {t.id for t in await mm_client.list_my_teams()}:
            # 404, never 403: confirming that a team exists is itself the leak.
            raise HTTPException(status_code=404, detail="team not found")

    base_url, token = _mm_endpoint(account, settings)

    if _server_is_failing(base_url):
        raise HTTPException(status_code=502, detail="mattermost unreachable")

    try:
        async with _make_http_client(base_url, token, _AVATAR_TIMEOUT_SECONDS) as client:
            r = await client.get(f"/teams/{team_id}/image")
            if r.status_code == 401:
                raise HTTPException(status_code=401, detail="token invalid")
            if r.status_code == 404:
                raise HTTPException(status_code=404, detail="team image not found")
            r.raise_for_status()
    except HTTPException:
        raise
    except httpx.HTTPStatusError as exc:
        if exc.response.status_code >= 500:
            _remember_server_failure(base_url)
        raise HTTPException(status_code=502, detail="mattermost error") from None
    except httpx.RequestError:
        _remember_server_failure(base_url)
        raise HTTPException(status_code=502, detail="mattermost unreachable") from None

    content_type = r.headers.get("content-type", "image/png").split(";")[0].strip().lower()
    if content_type not in _RASTER_IMAGE_MIMES:
        # Same reasoning as the avatar route: api4 sets image/png on this route,
        # so anything else came from something in front of Mattermost.
        _remember_server_failure(base_url)
        raise HTTPException(status_code=502, detail="mattermost error")

    return Response(
        content=r.content,
        media_type=content_type,
        headers={"Cache-Control": f"private, max-age={_AVATAR_CACHE_SECONDS}"},
    )


@router.get("/file/{file_id}")
async def mm_file(
    file_id: str,
    account_id: uuid.UUID,
    request: Request,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
    settings: Annotated[Settings, Depends(settings_dep)],
    disposition: Annotated[str | None, Query(max_length=16)] = None,
    preview: Annotated[str | None, Query(max_length=16)] = None,
) -> Response:
    """The bytes of a file attached to a Mattermost post.

    Proxied with the stored token for `account_id`, so a client never handles
    it. `Range` is passed upstream, which is what lets a browser scrub through
    a video without pulling the whole file.

    Images, video and audio come back inline; everything else is marked as a
    download. `disposition=attachment` forces the download for an inline type
    too. `preview=html` is the one way to get an HTML attachment rendered
    rather than downloaded, and it comes back under a locked-down CSP meant for
    a sandboxed iframe.

    400 on a malformed id, 401 when the linked token no longer works, 404 when
    the file is gone.
    """
    # MM file_ids are alphanumeric 26-char strings; strict filtering blocks
    # URL injection / path traversal in the upstream call.
    if not file_id.isalnum() or len(file_id) > 32:
        raise HTTPException(status_code=400, detail="invalid file_id")

    base_url, token = await _require_mm_account(session, settings, user.id, account_id)

    # Forward Range so the browser can scrub video without pulling the whole file.
    upstream_headers: dict[str, str] = {}
    range_header = request.headers.get("range")
    if range_header:
        upstream_headers["Range"] = range_header

    async with _make_http_client(base_url, token, 30.0) as client:
        r = await client.get(f"/files/{file_id}", headers=upstream_headers or None)
        if r.status_code == 401:
            raise HTTPException(status_code=401, detail="token invalid")
        if r.status_code == 404:
            raise HTTPException(status_code=404, detail="file not found")
        if r.status_code not in (200, 206):
            r.raise_for_status()

    content_type = r.headers.get("content-type", "application/octet-stream").split(";")[0].strip()
    upstream_filename = _extract_upstream_filename(r.headers)
    office_ext = document_preview.office_extension(upstream_filename)
    if office_ext:
        log.info("office_download", ext=office_ext, size=_size_bucket(len(r.content)))

    # Only inline raster images are worth a browser cache; other attachment
    # bytes must not outlive the session on disk.
    cacheable = (
        content_type in _RASTER_IMAGE_MIMES and disposition != "attachment" and preview != "html"
    )
    headers = {
        "Cache-Control": f"private, max-age={_FILE_CACHE_SECONDS}" if cacheable else "no-store",
        "X-Content-Type-Options": "nosniff",
    }

    # Opt-in HTML preview: serve as text/html inline under a strict CSP. The
    # frontend loads this into a sandboxed iframe; the CSP is the second layer.
    # Default (no ?preview=html) keeps the "HTML = download" policy.
    if preview == "html":
        return Response(
            content=r.content,
            media_type="text/html",
            headers={
                **headers,
                "Content-Disposition": "inline",
                "Content-Security-Policy": _HTML_PREVIEW_CSP,
                # Override the middleware's default X-Frame-Options: DENY so our
                # own same-origin sandboxed iframe can render the preview.
                "X-Frame-Options": "SAMEORIGIN",
            },
        )

    # Inline-safe MIMEs (incl. video/audio) render/stream in a tab; everything
    # else is forced to download. ?disposition=attachment lets the UI download
    # an otherwise-inline type (used by the card's download button).
    force_attachment = disposition == "attachment"
    headers["Content-Disposition"] = _content_disposition(
        content_type, upstream_filename, force_attachment=force_attachment
    )

    # Relay range/streaming headers so the browser knows partial fetches work.
    for h in ("accept-ranges", "content-range"):
        if h in r.headers:
            headers[h.title()] = r.headers[h]

    return Response(
        content=r.content, status_code=r.status_code, media_type=content_type, headers=headers
    )


@router.get("/file/{file_id}/{display_name}")
async def mm_file_named(
    file_id: str,
    display_name: str,
    account_id: uuid.UUID,
    request: Request,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
    settings: Annotated[Settings, Depends(settings_dep)],
    disposition: Annotated[str | None, Query(max_length=16)] = None,
    preview: Annotated[str | None, Query(max_length=16)] = None,
) -> Response:
    """The same bytes as `GET /api/mm/file/{file_id}`, with a filename on the URL.

    `display_name` is cosmetic and is not sent upstream: it is there because
    the browser's built-in PDF viewer titles the tab after the last path
    segment and ignores Content-Disposition. Same parameters, same answers.
    """
    # Same bytes as /file/{file_id}; the trailing display_name is cosmetic - it
    # is the last URL path segment, which the browser's built-in PDF viewer uses
    # as its title (it ignores Content-Disposition there). Not used upstream.
    return await mm_file(
        file_id=file_id,
        account_id=account_id,
        request=request,
        user=user,
        session=session,
        settings=settings,
        disposition=disposition,
        preview=preview,
    )


# One worker per pod, so these are the whole backend's. A fetch slot is held
# until the converter slot is taken: sources in memory <= fetch slots + 1.
_FETCH_SLOTS = asyncio.Semaphore(2)
_CONVERT_SLOT = asyncio.Semaphore(1)
_SLOT_WAIT_SECONDS = 5.0
# One preview per user, so one user's slow server can hold one fetch slot at most.
_PREVIEWS_IN_FLIGHT: set[uuid.UUID] = set()
# httpx times each read on its own; a server that trickles the file would hold the slot.
_PREVIEW_SOURCE_DEADLINE_SECONDS = 20.0
_CLIENT_GONE = 499

_SIZE_BUCKETS = (
    (100 * 1024, "<100k"),
    (1024 * 1024, "<1m"),
    (5 * 1024 * 1024, "<5m"),
    (20 * 1024 * 1024 + 1, "<=20m"),
)


def _size_bucket(size: int | None) -> str:
    if size is None:
        return "-"
    for limit, label in _SIZE_BUCKETS:
        if size < limit:
            return label
    return ">20m"


def _ms_since(started: float) -> int:
    return round((monotonic() - started) * 1000)


@dataclass
class _PreviewTrace:
    outcome: str = "error"
    ext: str = "-"
    size: int | None = None
    queue_ms: int = 0
    convert_ms: int = 0
    converter_status: int | None = None
    filename: str | None = None


def _preview_problem(exc: document_preview.PreviewError) -> Problem:
    return Problem(
        status=exc.status_code,
        type_uri=f"{PROBLEM_BASE}/document-preview/{exc.code}",
        title=document_preview.PROBLEM_TITLE,
        detail=exc.message,
    )


def _is_navigation(request: Request) -> bool:
    return request.headers.get("sec-fetch-dest") == "document"


def _error_page(status_code: int, message: str, download_url: str | None = None) -> Response:
    return Response(
        content=document_preview.error_page(message, download_url),
        status_code=status_code,
        media_type="text/html; charset=utf-8",
        headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"},
    )


def _preview_error_page(
    exc: HTTPException, file_id: str, account_id: uuid.UUID, filename: str
) -> Response:
    download_url = None
    if isinstance(exc, Problem):
        message = document_preview.PreviewError(exc.type.rsplit("/", 1)[1]).message
        download_url = (
            f"{API_URL_PREFIX}/mm/file/{file_id}/{quote(filename, safe='')}"
            f"?account_id={account_id}&disposition=attachment"
        )
    elif exc.status_code == 404:
        message = document_preview.FILE_GONE_MESSAGE
    else:
        message = document_preview.GENERIC_MESSAGE
    return _error_page(exc.status_code, message, download_url)


class _PreviewRoute(APIRoute):
    """The Dutch page also for what fails before the handler runs: the session,
    the query and the rate limit."""

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handler = super().get_route_handler()

        async def preview_route_handler(request: Request) -> Response:
            try:
                return await handler(request)
            except (StarletteHTTPException, RequestValidationError) as exc:
                if not _is_navigation(request):
                    raise
                if isinstance(exc, RateLimitExceeded):
                    # The app's handler logs the refusal; only the body differs.
                    await request.app.exception_handlers[RateLimitExceeded](request, exc)
                    return _error_page(429, document_preview.MESSAGES["rate-limited"])
                if isinstance(exc, RequestValidationError):
                    return _error_page(422, document_preview.GENERIC_MESSAGE)
                if exc.status_code == 401:
                    return _error_page(401, document_preview.SIGNED_OUT_MESSAGE)
                return _error_page(exc.status_code, document_preview.GENERIC_MESSAGE)

        return preview_route_handler


async def _fetch_preview_source(
    base_url: str, token: str, file_id: str, trace: _PreviewTrace
) -> tuple[str, bytes]:
    limit = document_preview.MAX_SOURCE_BYTES
    async with (
        _make_http_client(base_url, token, 30.0) as client,
        # A compressed body is decoded a whole chunk at a time, before the size check sees it.
        client.stream("GET", f"/files/{file_id}", headers={"Accept-Encoding": "identity"}) as r,
    ):
        if r.status_code == 401:
            raise HTTPException(status_code=401, detail="token invalid")
        if r.status_code == 404:
            raise HTTPException(status_code=404, detail="file not found")
        encodings = {e.lower() for e in r.headers.get_list("content-encoding", split_commas=True)}
        if r.status_code != 200 or encodings - {"identity"}:
            raise HTTPException(status_code=502, detail="mattermost error")
        trace.filename = _extract_upstream_filename(r.headers)
        trace.ext = document_preview.office_extension(trace.filename) or "other"
        extension = document_preview.convertible_extension(trace.filename)
        if extension is None:
            raise document_preview.PreviewError("not-supported")
        declared = r.headers.get("content-length", "")
        if declared.isdigit() and int(declared) > limit:
            trace.size = int(declared)
            raise document_preview.PreviewError("too-large")
        chunks: list[bytes] = []
        size = 0
        async for chunk in r.aiter_bytes():
            size += len(chunk)
            if size > limit:
                trace.size = size
                raise document_preview.PreviewError("too-large")
            chunks.append(chunk)
        trace.size = size
    return extension, b"".join(chunks)


@limiter.limit("20/minute")
async def mm_file_pdf_preview(
    request: Request,
    file_id: str,
    display_name: str,
    account_id: uuid.UUID,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> Response:
    """A Word, ODF or PowerPoint attachment converted to PDF.

    The bytes come through the same token-scoped proxy as `/file/{file_id}`,
    pass a content check, and go to the document converter; the PDF comes back
    inline and `no-store`, and nothing is kept. `display_name` is cosmetic, as
    on the named file route: it names the PDF when it opens in a tab of its own.

    A preview that cannot be made is `application/problem+json`, typed
    `/problems/document-preview/<code>`; a tab of its own (`Sec-Fetch-Dest:
    document`) gets its errors as a short Dutch HTML page with the same status.

    Rate limit: 20/minute. A conversion costs real CPU, unlike a byte proxy.
    """
    trace = _PreviewTrace()
    try:
        return await _pdf_preview(request, file_id, account_id, user, session, settings, trace)
    except HTTPException as exc:
        trace.outcome = (
            exc.type.rsplit("/", 1)[1] if isinstance(exc, Problem) else f"http-{exc.status_code}"
        )
        if _is_navigation(request):
            return _preview_error_page(exc, file_id, account_id, trace.filename or display_name)
        raise
    finally:
        log.info(
            "document_preview",
            outcome=trace.outcome,
            ext=trace.ext,
            size=_size_bucket(trace.size),
            queue_ms=trace.queue_ms,
            convert_ms=trace.convert_ms,
            converter_status=trace.converter_status,
        )


router.add_api_route(
    "/file/{file_id}/pdf/{display_name}",
    mm_file_pdf_preview,
    methods=["GET"],
    responses=RATE_LIMITED,
    route_class_override=_PreviewRoute,
)


async def _pdf_preview(
    request: Request,
    file_id: str,
    account_id: uuid.UUID,
    user: User,
    session: AsyncSession,
    settings: Settings,
    trace: _PreviewTrace,
) -> Response:
    if not file_id.isalnum() or len(file_id) > 32:
        raise HTTPException(status_code=400, detail="invalid file_id")
    try:
        if not document_preview.preview_enabled(settings):
            raise document_preview.PreviewError("not-available")
        base_url, token = await _require_mm_account(session, settings, user.id, account_id)
        if user.id in _PREVIEWS_IN_FLIGHT:
            raise document_preview.PreviewError("busy")
        _PREVIEWS_IN_FLIGHT.add(user.id)
        try:
            pdf = await _convert_in_slots(request, base_url, token, file_id, settings, trace)
        finally:
            _PREVIEWS_IN_FLIGHT.discard(user.id)
    except document_preview.PreviewError as exc:
        trace.converter_status = exc.converter_status
        raise _preview_problem(exc) from None

    if pdf is None:
        trace.outcome = "disconnected"
        return Response(status_code=_CLIENT_GONE)
    trace.outcome = "ok"
    return Response(
        content=pdf,
        media_type="application/pdf",
        headers={
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Disposition": _content_disposition(
                "application/pdf", document_preview.pdf_filename(trace.filename or "")
            ),
        },
    )


async def _take_slot(slot: asyncio.Semaphore, trace: _PreviewTrace) -> None:
    started = monotonic()
    try:
        async with asyncio.timeout(_SLOT_WAIT_SECONDS):
            await slot.acquire()
    except TimeoutError:
        raise document_preview.PreviewError("busy") from None
    finally:
        trace.queue_ms += _ms_since(started)


async def _convert_in_slots(
    request: Request,
    base_url: str,
    token: str,
    file_id: str,
    settings: Settings,
    trace: _PreviewTrace,
) -> bytes | None:
    """The PDF, or None when the client left first."""
    await _take_slot(_FETCH_SLOTS, trace)
    fetch_slot_held = True
    try:
        if await request.is_disconnected():
            return None
        try:
            async with asyncio.timeout(_PREVIEW_SOURCE_DEADLINE_SECONDS):
                extension, content = await _fetch_preview_source(base_url, token, file_id, trace)
        except (httpx.RequestError, TimeoutError):
            raise HTTPException(status_code=502, detail="mattermost unreachable") from None
        upload_ext = await asyncio.to_thread(document_preview.upload_extension, extension, content)
        await _take_slot(_CONVERT_SLOT, trace)
        _FETCH_SLOTS.release()
        fetch_slot_held = False
        try:
            if await request.is_disconnected():
                return None
            started = monotonic()
            try:
                pdf = await document_preview.convert_to_pdf(content, upload_ext, settings)
            finally:
                trace.convert_ms = _ms_since(started)
        finally:
            _CONVERT_SLOT.release()
    finally:
        if fetch_slot_held:
            _FETCH_SLOTS.release()
    trace.converter_status = 200
    return pdf


@router.get("/emoji/custom", response_model=list[CustomEmoji], responses=RATE_LIMITED)
@limiter.limit("60/minute")
async def mm_custom_emoji_list(
    request: Request,
    account_id: uuid.UUID,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> list[CustomEmoji]:
    """Every custom emoji of the server `account_id` names, sorted by name, up
    to 2000; the client filters. Cached per account for ten minutes, and an
    emoji the image proxy resolves joins the list sooner. The image of each
    comes from `GET /api/mm/emoji/name/{name}`.

    A server with custom emoji switched off answers an empty list, not an
    error. 401 when the linked token no longer works, 404 when the account is
    not yours, 502 when Mattermost fails. Rate limit: 60/minute.
    """
    account = await mm_account_or_404(session, user.id, account_id)
    client = mm_client_for_account(account, settings)
    try:
        names = await client.list_custom_emoji()
    except MattermostTokenInvalidError:
        raise HTTPException(status_code=401, detail="token invalid") from None
    except MattermostError:
        raise HTTPException(status_code=502, detail="mattermost error") from None
    except httpx.RequestError:
        raise HTTPException(status_code=502, detail="mattermost unreachable") from None
    return [CustomEmoji(name=name) for name in names]


@router.get("/emoji/name/{emoji_name}")
async def mm_custom_emoji(
    emoji_name: str,
    account_id: uuid.UUID,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> Response:
    """The image for a custom emoji, by name, from the server `account_id` names.

    Two hops upstream, because Mattermost has no fetch-image-by-name route: the
    name is resolved to an id, then the image is fetched. Standard unicode
    emoji are not here - only the ones an admin uploaded.

    Answers a transparent 1x1 PNG rather than an error when the emoji resolves
    to something that is not an image. 400 on a name outside Mattermost's
    charset, 401 when the linked token no longer works, 404 when no such emoji
    exists or the server has custom emoji switched off, 502 when Mattermost
    fails.
    """
    # Strict name charset: matches Mattermost IsValidEmojiName and blocks any
    # path/URL injection into the upstream request.
    if not _EMOJI_NAME_RE.fullmatch(emoji_name):
        raise HTTPException(status_code=400, detail="invalid emoji name")

    account = await mm_account_or_404(session, user.id, account_id)
    client = mm_client_for_account(account, settings)
    try:
        img = await client.get_custom_emoji_image(emoji_name)
    except MattermostTokenInvalidError:
        raise HTTPException(status_code=401, detail="token invalid") from None
    except MattermostError:
        raise HTTPException(status_code=502, detail="mattermost error") from None
    except httpx.RequestError:
        raise HTTPException(status_code=502, detail="mattermost unreachable") from None
    if img is None:
        raise HTTPException(status_code=404, detail="emoji not found")

    content_type = img.content_type.split(";")[0].strip().lower()
    if content_type not in _RASTER_IMAGE_MIMES:
        return Response(
            content=_TRANSPARENT_PNG,
            media_type="image/png",
            headers={"Cache-Control": f"public, max-age={_EMOJI_PLACEHOLDER_CACHE_SECONDS}"},
        )
    return Response(
        content=img.content,
        media_type=content_type,
        headers={"Cache-Control": f"private, max-age={_EMOJI_CACHE_SECONDS}"},
    )
