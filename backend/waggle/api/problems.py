"""RFC 9457 problem+json errors for /api/me/* endpoints.

Adds a Problem(HTTPException) subclass with stable type-URLs, helper
constructors per error-class, and an app-level exception handler that
serializes Problem instances to application/problem+json. Existing
endpoints raise plain HTTPException and keep their {detail: ...} format -
only routes that explicitly raise Problem get problem+json.

For Pydantic validation errors (RequestValidationError), only paths under
/api/me/* are converted to problem+json - other paths keep FastAPI's
default 422 shape.
"""

from collections.abc import Sequence
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from ..config import API_URL_PREFIX
from ..units import mb

PROBLEM_BASE = "/problems"

_ME_PREFIX = f"{API_URL_PREFIX}/me/"


class Problem(HTTPException):
    """RFC 9457-shaped error.

    Subclassing HTTPException means FastAPI's existing machinery (OpenAPI
    docs, middleware, request-context propagation) still works.
    """

    def __init__(
        self,
        *,
        status: int,
        type_uri: str,
        title: str,
        detail: str | None = None,
        instance: str | None = None,
        **extras: Any,
    ):
        super().__init__(status_code=status, detail=detail)
        self.type = type_uri
        self.title = title
        self.instance = instance
        self.extras = extras


def _problem_json_response(request: Request, exc: Problem) -> JSONResponse:
    body: dict[str, Any] = {
        "type": exc.type,
        "title": exc.title,
        "status": exc.status_code,
        "detail": exc.detail,
        "instance": exc.instance or str(request.url.path),
    }
    body.update(exc.extras)
    body = {k: v for k, v in body.items() if v is not None}
    return JSONResponse(
        status_code=exc.status_code,
        content=body,
        media_type="application/problem+json",
    )


def _scrub_errors(errors: Sequence[Any]) -> list[dict[str, Any]]:
    # Pydantic puts the submitted value in every error dict ("input", and
    # sometimes inside "ctx"); on the import route that is a whole export
    # bundle. Keep only the keys that locate and name the problem.
    return [
        {k: e[k] for k in ("type", "loc", "msg") if k in e} for e in errors if isinstance(e, dict)
    ]


def register_problem_handlers(app: FastAPI) -> None:
    """Register Problem and prefixed-422 handlers on the app."""

    @app.exception_handler(Problem)
    async def _handle_problem(request: Request, exc: Problem):
        return _problem_json_response(request, exc)

    @app.exception_handler(RequestValidationError)
    async def _handle_validation_error(request: Request, exc: RequestValidationError):
        if request.url.path.startswith(_ME_PREFIX):
            return JSONResponse(
                status_code=422,
                content={
                    "type": f"{PROBLEM_BASE}/validation-error",
                    "title": "Ongeldig verzoek",
                    "status": 422,
                    "detail": "Een of meer velden zijn ongeldig.",
                    "instance": str(request.url.path),
                    "errors": _scrub_errors(exc.errors()),
                },
                media_type="application/problem+json",
            )
        # Fall back to FastAPI's default 422 shape for non-me paths.
        # Serialize errors to a JSON-safe list matching FastAPI's standard shape.
        import json as _json

        try:
            errors_serializable = _json.loads(_json.dumps(_scrub_errors(exc.errors()), default=str))
        except Exception:  # noqa: BLE001 - JSON serialization fallback for non-encodable errors
            errors_serializable = [{"msg": "Validation error"}]
        return JSONResponse(
            status_code=422,
            content={"detail": errors_serializable},
        )


# ---------------------------------------------------------------------------
# Helper constructors with stable type-URLs.
# ---------------------------------------------------------------------------


def authentication_required() -> Problem:
    return Problem(
        status=401,
        type_uri=f"{PROBLEM_BASE}/authentication-required",
        title="Niet ingelogd",
        detail="Log opnieuw in om door te gaan.",
    )


def rate_limit_exceeded() -> Problem:
    return Problem(
        status=429,
        type_uri=f"{PROBLEM_BASE}/rate-limit-exceeded",
        title="Te veel verzoeken",
        detail="Wacht een moment voor je opnieuw probeert.",
    )


def payload_too_large(max_bytes: int) -> Problem:
    return Problem(
        status=413,
        type_uri=f"{PROBLEM_BASE}/payload-too-large",
        title="Bestand te groot",
        detail=f"Het bestand is groter dan {mb(max_bytes)} MB.",
    )


def validation_error(detail: str | None = None) -> Problem:
    return Problem(
        status=400,
        type_uri=f"{PROBLEM_BASE}/validation-error",
        title="Ongeldige bundel",
        detail=detail or "De bundel kan niet gelezen worden.",
    )


def unsupported_format_version(received: int, supported: list[int]) -> Problem:
    return Problem(
        status=400,
        type_uri=f"{PROBLEM_BASE}/unsupported-format-version",
        title="Bundel-versie niet ondersteund",
        detail=f"format_version {received} wordt niet gelezen door deze versie.",
        format_version_received=received,
        format_version_supported=supported,
    )


def recovery_key_required() -> Problem:
    return Problem(
        status=400,
        type_uri=f"{PROBLEM_BASE}/recovery-key-required",
        title="Herstelcode vereist",
        detail="Dit bestand is versleuteld. Geef de bijbehorende herstelcode op.",
    )


def decryption_failed() -> Problem:
    return Problem(
        status=400,
        type_uri=f"{PROBLEM_BASE}/decryption-failed",
        title="Ontsleutelen mislukt",
        detail="De opgegeven herstelcode klopt niet of het bestand is gewijzigd.",
    )


def decrypted_payload_invalid(detail: str | None = None) -> Problem:
    return Problem(
        status=400,
        type_uri=f"{PROBLEM_BASE}/decrypted-payload-invalid",
        title="Bundel-inhoud ongeldig",
        detail=detail or "De ontsleutelde bundel kan niet gelezen worden.",
    )
