"""Office documents to PDF, through a Gotenberg converter.

Nothing is cached or stored here. See docs/security.md, "Office-document previews".
"""

from __future__ import annotations

import asyncio
import html
import logging

import httpx

from ..config import Settings
from . import office_sniff

logger = logging.getLogger(__name__)

CONVERTIBLE_EXTENSIONS = frozenset({"doc", "docx", "odt", "rtf", "ppt", "pptx", "odp"})
OFFICE_EXTENSIONS = CONVERTIBLE_EXTENSIONS | {"xls", "xlsx", "ods"}

# Above Gotenberg's --api-timeout=20s, so its 503 arrives first.
_CONVERT_TIMEOUT = httpx.Timeout(25.0, connect=5.0)
# httpx times each read on its own, so a trickled answer needs a total deadline too.
_CONVERT_DEADLINE_SECONDS = 25.0
# Under the converter's --api-body-limit=21MB; equals the frontend's MAX_PREVIEW_SOURCE_BYTES.
MAX_SOURCE_BYTES = 20 * 1024 * 1024
_MAX_PDF_BYTES = 64 * 1024 * 1024
_MAX_ERROR_BODY = 4096
# Gotenberg 9.16 says "is password-protected"; releases before 8.39 "a password
# may be required". Its other 400s mention the password field only when one was sent.
_PASSWORD_HINTS = (b"is password-protected", b"password may be required")

_STATUS = {
    "not-available": 404,
    "too-large": 413,
    "not-supported": 415,
    "not-a-document": 422,
    "password-protected": 422,
    "cannot-convert": 422,
    "rate-limited": 429,
    "busy": 503,
    "unavailable": 503,
    "timeout": 504,
    "converter-error": 502,
}

# The preview's Dutch copy: the problem `detail` the frontend shows, and the error page.
GENERIC_MESSAGE = "Het voorbeeld kon niet worden gemaakt."
FILE_GONE_MESSAGE = "Het bestand is niet meer beschikbaar."
SIGNED_OUT_MESSAGE = (
    "Je bent niet meer ingelogd bij Waggle. Log opnieuw in en open het voorbeeld dan opnieuw."
)
MESSAGES = {
    "not-available": GENERIC_MESSAGE,
    "too-large": "Dit bestand is te groot voor een voorbeeld.",
    "not-supported": "Van dit soort bestand kan geen voorbeeld worden gemaakt.",
    "not-a-document": (
        "Dit bestand is geen geldig Word-, ODF- of PowerPoint-bestand, of het is beschadigd."
    ),
    "password-protected": "Dit bestand is met een wachtwoord beveiligd.",
    "cannot-convert": (
        "Van dit bestand kan geen voorbeeld worden gemaakt. Het is mogelijk beschadigd."
    ),
    "rate-limited": (
        "Je vraagt te veel voorbeelden achter elkaar. Probeer het over een minuut opnieuw."
    ),
    "busy": "Er wordt nu een ander voorbeeld gemaakt. Probeer het zo opnieuw.",
    "unavailable": "Het voorbeeld is nu niet beschikbaar. Probeer het later opnieuw.",
    "timeout": (
        "Het voorbeeld maken duurde te lang. Dit bestand is te groot of te ingewikkeld"
        " voor een voorbeeld."
    ),
    "converter-error": GENERIC_MESSAGE,
}
PROBLEM_TITLE = "Geen voorbeeld"
_DOWNLOAD_LABEL = "Origineel downloaden"

_production_without_credentials_logged = False


class PreviewError(Exception):
    def __init__(self, code: str, converter_status: int | None = None) -> None:
        super().__init__(code)
        self.code = code
        self.status_code = _STATUS[code]
        self.converter_status = converter_status

    @property
    def message(self) -> str:
        return MESSAGES[self.code]


def preview_enabled(settings: Settings) -> bool:
    """Whether previews are on. Production also needs both credentials, or the
    converter would answer anything the network policy lets through."""
    global _production_without_credentials_logged
    if not settings.document_converter_url:
        return False
    if settings.environment == "production" and not (
        settings.document_converter_username
        and settings.document_converter_password.get_secret_value()
    ):
        if not _production_without_credentials_logged:
            _production_without_credentials_logged = True
            logger.error(
                "document preview off: WAGGLE_DOCUMENT_CONVERTER_URL is set but"
                " the converter credentials are not"
            )
        return False
    return True


def convertible_extension(filename: str | None) -> str | None:
    """The lower-case extension when the preview takes it, else None.

    The name decides whether to try, not the mime type: Mattermost reports
    `application/octet-stream` for many of these files. The content gate in
    `upload_extension` then decides what the bytes really are.
    """
    ext = office_extension(filename)
    return ext if ext in CONVERTIBLE_EXTENSIONS else None


def office_extension(filename: str | None) -> str | None:
    if not filename or "." not in filename:
        return None
    ext = filename.rsplit(".", 1)[1].lower()
    return ext if ext in OFFICE_EXTENSIONS else None


def pdf_filename(filename: str) -> str:
    stem = filename.rsplit(".", 1)[0] if "." in filename else filename
    return f"{stem or 'document'}.pdf"


def upload_extension(extension: str, content: bytes) -> str:
    """The extension the converter gets, from what the bytes are.

    CPU-bound; run it off the event loop.
    """
    try:
        return office_sniff.upload_extension(extension, content)
    except office_sniff.RejectedError as exc:
        raise PreviewError(exc.code) from None


def error_page(message: str, download_url: str | None) -> str:
    link = (
        f'<p><a href="{html.escape(download_url)}">{_DOWNLOAD_LABEL}</a></p>'
        if download_url
        else ""
    )
    return (
        '<!DOCTYPE html>\n<html lang="nl">\n<head>\n<meta charset="utf-8">\n'
        '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
        f"<title>{PROBLEM_TITLE}</title>\n</head>\n<body>\n<h1>{PROBLEM_TITLE}</h1>\n"
        f"<p>{html.escape(message)}</p>\n{link}\n</body>\n</html>\n"
    )


def _make_converter_client(settings: Settings) -> httpx.AsyncClient:
    """Tests monkeypatch this to inject a MockTransport."""
    auth = None
    if settings.document_converter_username:
        auth = httpx.BasicAuth(
            settings.document_converter_username,
            settings.document_converter_password.get_secret_value(),
        )
    return httpx.AsyncClient(
        base_url=settings.document_converter_url.rstrip("/"),
        auth=auth,
        timeout=_CONVERT_TIMEOUT,
    )


async def _read_capped(response: httpx.Response, cap: int) -> bytes | None:
    chunks: list[bytes] = []
    size = 0
    async for chunk in response.aiter_bytes():
        size += len(chunk)
        if size > cap:
            return None
        chunks.append(chunk)
    return b"".join(chunks)


async def convert_to_pdf(content: bytes, extension: str, settings: Settings) -> bytes:
    """Convert one document to PDF. `extension` is what the content gate detected:
    LibreOffice picks its import filter by content and takes the upload name only as a hint."""
    data = {"nativeTaggedPdf": "true"}
    files = {"files": (f"document.{extension}", content)}
    try:
        async with (
            asyncio.timeout(_CONVERT_DEADLINE_SECONDS),
            _make_converter_client(settings) as client,
            client.stream(
                "POST",
                "/forms/libreoffice/convert",
                data=data,
                files=files,
                # A compressed body is decoded a whole chunk at a time, before the cap sees it.
                headers={"Accept-Encoding": "identity"},
            ) as r,
        ):
            encodings = r.headers.get_list("content-encoding", split_commas=True)
            if {e.lower() for e in encodings} - {"identity"}:
                raise PreviewError("converter-error", r.status_code)
            if r.status_code == 200:
                pdf = await _read_capped(r, _MAX_PDF_BYTES)
                if pdf is None or not pdf.startswith(b"%PDF-"):
                    raise PreviewError("converter-error", 200)
                return pdf
            if r.status_code == 400:
                body = (await _read_capped(r, _MAX_ERROR_BODY) or b"").lower()
                if any(hint in body for hint in _PASSWORD_HINTS):
                    raise PreviewError("password-protected", 400)
                raise PreviewError("cannot-convert", 400)
    except httpx.TimeoutException as exc:
        if isinstance(exc, httpx.ConnectTimeout | httpx.PoolTimeout):
            raise PreviewError("unavailable") from None
        raise PreviewError("timeout") from None
    except TimeoutError:
        raise PreviewError("timeout") from None
    except httpx.RequestError:
        raise PreviewError("unavailable") from None

    if r.status_code == 503:
        raise PreviewError("timeout", 503)
    # Gotenberg stopped LibreOffice before it reached the memory limit.
    if r.status_code == 422:
        raise PreviewError("too-large", 422)
    if r.status_code == 429:
        raise PreviewError("busy", 429)
    raise PreviewError("converter-error", r.status_code)
