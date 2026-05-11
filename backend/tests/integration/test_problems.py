"""Integration tests for problem+json error responses on /api/me/*."""

import pytest
from fastapi import APIRouter, FastAPI

from waggle.api.problems import (
    Problem,
    register_problem_handlers,
    validation_error,
)


def test_problem_class_carries_rfc9457_fields() -> None:
    p = Problem(
        status=400,
        type_uri="/problems/test",
        title="Test",
        detail="something",
        instance="/api/me/test",
    )
    assert p.status_code == 400
    assert p.type == "/problems/test"
    assert p.title == "Test"
    assert p.detail == "something"
    assert p.instance == "/api/me/test"


def test_problem_class_supports_extras_for_extension_members() -> None:
    p = Problem(
        status=400,
        type_uri="/problems/x",
        title="x",
        format_version_received=2,
        format_version_supported=[1],
    )
    assert p.extras == {
        "format_version_received": 2,
        "format_version_supported": [1],
    }


# The integration tests below build a tiny FastAPI app with handlers
# registered, so we can assert the actual JSON response shape.


@pytest.fixture
def problem_app():
    app = FastAPI()

    test_router = APIRouter(prefix="/api/me", tags=["test"])

    @test_router.post("/raises")
    async def raises_problem():
        raise Problem(
            status=400,
            type_uri="/problems/test",
            title="Test problem",
            detail="for testing",
        )

    # Pydantic-validation route in /api/me/* path
    from pydantic import BaseModel

    class TestBody(BaseModel):
        n: int

    @test_router.post("/validate")
    async def validate_body(body: TestBody):
        return {"ok": True}

    # Same path outside /api/me/*
    other_router = APIRouter(prefix="/api/other")

    @other_router.post("/validate")
    async def validate_other(body: TestBody):
        return {"ok": True}

    app.include_router(test_router)
    app.include_router(other_router)
    register_problem_handlers(app)

    return app


@pytest.fixture
def problem_client(problem_app):
    from httpx import ASGITransport, AsyncClient

    async def _client():
        async with AsyncClient(
            transport=ASGITransport(app=problem_app),
            base_url="http://testserver",
        ) as ac:
            yield ac

    return _client


async def test_raised_problem_returns_problem_json_content_type(problem_client) -> None:
    async for client in problem_client():
        r = await client.post("/api/me/raises")
        assert r.status_code == 400
        assert r.headers["content-type"].startswith("application/problem+json")


async def test_raised_problem_body_has_rfc9457_fields(problem_client) -> None:
    async for client in problem_client():
        r = await client.post("/api/me/raises")
        body = r.json()
        assert body["type"] == "/problems/test"
        assert body["title"] == "Test problem"
        assert body["status"] == 400
        assert body["detail"] == "for testing"
        assert body["instance"] == "/api/me/raises"


async def test_validation_error_on_me_route_is_problem_json(problem_client) -> None:
    async for client in problem_client():
        r = await client.post("/api/me/validate", json={"n": "not-an-int"})
        assert r.status_code == 422
        assert r.headers["content-type"].startswith("application/problem+json")
        body = r.json()
        assert body["type"] == "/problems/validation-error"
        assert body["status"] == 422
        assert "errors" in body  # pydantic's structured errors


async def test_validation_error_on_other_route_keeps_default_shape(problem_client) -> None:
    async for client in problem_client():
        r = await client.post("/api/other/validate", json={"n": "not-an-int"})
        assert r.status_code == 422
        # Default FastAPI shape: {"detail": [...]}
        assert r.headers["content-type"].startswith("application/json")
        assert "detail" in r.json()
        assert "type" not in r.json()


def test_validation_error_helper_returns_correctly_typed_problem() -> None:
    p = validation_error(detail="x")
    assert p.status_code == 400
    assert p.type == "/problems/validation-error"
    assert p.title  # non-empty
