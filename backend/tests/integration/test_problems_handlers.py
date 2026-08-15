"""Integration tests for register_problem_handlers fallback paths.

Covers:
- Non-/api/me/* validation error -> legacy {"detail": [...]} 422 shape
  with the JSON-safe serialization fallback (lines 86-97 of api/problems.py).
- The except-branch of the json.dumps fallback (line 92-93) using a
  monkeypatched json.dumps that raises.
- Helper constructors not yet covered: rate_limit_exceeded, decryption_failed,
  decrypted_payload_invalid, recovery_key_required, unsupported_format_version.
"""

from __future__ import annotations

import pytest
from fastapi import APIRouter, FastAPI
from httpx import ASGITransport, AsyncClient
from pydantic import BaseModel

from waggle.api.problems import (
    decrypted_payload_invalid,
    decryption_failed,
    rate_limit_exceeded,
    recovery_key_required,
    register_problem_handlers,
    unsupported_format_version,
)


@pytest.fixture
def fallback_app() -> FastAPI:
    """A minimal FastAPI app with one /api/me/* and one non-/api/me/* route
    that both expect a typed body, so a bad JSON triggers RequestValidationError.
    """
    app = FastAPI()

    class Body(BaseModel):
        n: int

    me_router = APIRouter(prefix="/api/me")

    @me_router.post("/validate")
    async def validate_me(body: Body):
        return {"ok": True}

    other_router = APIRouter(prefix="/api/other")

    @other_router.post("/validate")
    async def validate_other(body: Body):
        return {"ok": True}

    app.include_router(me_router)
    app.include_router(other_router)
    register_problem_handlers(app)
    return app


async def _post_json(app: FastAPI, path: str, payload: dict) -> tuple[int, dict, str]:
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as ac:
        r = await ac.post(path, json=payload)
    return r.status_code, r.json(), r.headers.get("content-type", "")


async def test_validation_error_outside_me_path_uses_legacy_shape(fallback_app) -> None:
    status, body, ctype = await _post_json(fallback_app, "/api/other/validate", {"n": "not-an-int"})
    assert status == 422
    # Default FastAPI 422 shape has top-level "detail" (list of errors), no "type".
    assert "detail" in body
    assert isinstance(body["detail"], list)
    assert "type" not in body
    assert ctype.startswith("application/json")


async def test_validation_error_outside_me_path_serializes_non_json_safe_errors(
    fallback_app, monkeypatch
) -> None:
    """Force the json.dumps path to raise so the except branch (lines 92-93)
    is exercised. The handler must still return 422 with a placeholder error.

    We patch RequestValidationError.errors to return an object whose serialization
    fails even with default=str (because str() itself raises). That triggers the
    handler's except clause without breaking unrelated JSONResponse encoding.
    """
    from fastapi.exceptions import RequestValidationError

    class _Exploding:
        def __repr__(self) -> str:  # called by json.dumps default=str fallback path
            raise RuntimeError("repr boom")

        def __str__(self) -> str:  # called by default=str
            raise RuntimeError("str boom")

    def _broken_errors(self):
        # Inside a dict, so the entry survives the input-scrub and still
        # reaches json.dumps.
        return [{"type": "x", "loc": ("body",), "msg": _Exploding()}]

    monkeypatch.setattr(RequestValidationError, "errors", _broken_errors)
    status, body, _ = await _post_json(fallback_app, "/api/other/validate", {"n": "not-an-int"})
    assert status == 422
    assert body == {"detail": [{"msg": "Validation error"}]}


async def test_validation_error_drops_non_dict_error_entries(fallback_app, monkeypatch) -> None:
    """A non-dict entry cannot carry type/loc/msg and is dropped by the scrub."""
    from fastapi.exceptions import RequestValidationError

    monkeypatch.setattr(RequestValidationError, "errors", lambda self: ["garbage", 42])
    status, body, _ = await _post_json(fallback_app, "/api/other/validate", {"n": "not-an-int"})
    assert status == 422
    assert body == {"detail": []}


async def test_validation_error_inside_me_path_uses_problem_json(fallback_app) -> None:
    status, body, ctype = await _post_json(fallback_app, "/api/me/validate", {"n": "not-an-int"})
    assert status == 422
    assert ctype.startswith("application/problem+json")
    assert body["type"].endswith("/validation-error")
    assert "errors" in body


# ---------------------------------------------------------------------------
# Helper constructors with stable type-URLs
# ---------------------------------------------------------------------------


def test_rate_limit_exceeded_constructor() -> None:
    p = rate_limit_exceeded()
    assert p.status_code == 429
    assert p.type.endswith("/rate-limit-exceeded")
    assert p.title


def test_decryption_failed_constructor() -> None:
    p = decryption_failed()
    assert p.status_code == 400
    assert p.type.endswith("/decryption-failed")


def test_recovery_key_required_constructor() -> None:
    p = recovery_key_required()
    assert p.status_code == 400
    assert p.type.endswith("/recovery-key-required")


def test_decrypted_payload_invalid_default_detail() -> None:
    p = decrypted_payload_invalid()
    assert p.status_code == 400
    assert p.type.endswith("/decrypted-payload-invalid")
    assert "ongeldig" in p.detail.lower() or "lezen" in p.detail.lower()


def test_decrypted_payload_invalid_custom_detail() -> None:
    p = decrypted_payload_invalid(detail="custom")
    assert p.detail == "custom"


def test_unsupported_format_version_carries_extras() -> None:
    p = unsupported_format_version(received=99, supported=[1, 2])
    assert p.status_code == 400
    assert p.extras == {
        "format_version_received": 99,
        "format_version_supported": [1, 2],
    }
    # The detail mentions the received version.
    assert "99" in p.detail
