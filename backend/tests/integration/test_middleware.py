"""Integration tests for security headers added by origin_middleware."""

import contextlib

import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from waggle.api import auth as auth_api
from waggle.api.deps import db_session
from waggle.config import get_settings
from waggle.main import create_app


@pytest_asyncio.fixture
async def prod_client(session, monkeypatch):
    """A fully wired client whose backend believes it is in production."""
    monkeypatch.setenv("WAGGLE_ENVIRONMENT", "production")
    # A real production backend never has synthetic-auth enabled (the test
    # suite sets it globally in conftest); create_app() now hard-vetoes the
    # prod+flag combination, so a realistic prod client must pin it off.
    monkeypatch.setenv("WAGGLE_DEV_SYNTHETIC_AUTH", "0")
    get_settings.cache_clear()

    app = create_app(enable_lifespan=False)

    async def _session_override():
        yield session

    app.dependency_overrides[db_session] = _session_override

    with contextlib.suppress(Exception):
        auth_api.limiter.reset()

    transport = ASGITransport(app=app)
    async with AsyncClient(
        transport=transport,
        base_url="http://testserver",
        headers={"Origin": "http://localhost:5173"},
    ) as ac:
        yield ac

    app.dependency_overrides.clear()
    monkeypatch.delenv("WAGGLE_ENVIRONMENT", raising=False)
    get_settings.cache_clear()


async def test_json_response_has_nosniff_and_referrer_policy(client) -> None:
    r = await client.get("/api/health")
    assert r.status_code == 200
    assert r.headers["x-content-type-options"] == "nosniff"
    assert r.headers["referrer-policy"] == "strict-origin-when-cross-origin"
    # CSP is HTML-only, should not leak onto JSON responses.
    assert "content-security-policy" not in {k.lower() for k in r.headers}


async def test_dev_response_has_no_hsts(client) -> None:
    r = await client.get("/api/health")
    assert r.status_code == 200
    assert "strict-transport-security" not in {k.lower() for k in r.headers}


async def test_prod_response_has_hsts(prod_client) -> None:
    r = await prod_client.get("/api/health")
    assert r.status_code == 200
    hsts = r.headers["strict-transport-security"]
    assert "max-age=" in hsts
    assert "includeSubDomains" in hsts
    # 2-year minimum recommended by Forum Standaardisatie / internet.nl
    max_age = int(hsts.split("max-age=")[1].split(";")[0])
    assert max_age >= 31536000


async def test_mutating_request_with_cross_site_fetch_rejected(client):
    """Sec-Fetch-Site: cross-site must return 403 on mutating verbs (defense-
    in-depth on top of Origin-check).

    Uses the allowed Origin so the existing Origin-check would pass - only
    Sec-Fetch-Site must trigger the 403.
    """
    # client fixture default Origin is http://localhost:5173 (allowed).
    # Explicitly pass the same allowed origin + Sec-Fetch-Site: cross-site so
    # only the new Sec-Fetch-Site check can produce the 403.
    resp = await client.post(
        "/api/auth/login",
        headers={"Sec-Fetch-Site": "cross-site"},
    )
    assert resp.status_code == 403


async def test_mutating_request_with_same_origin_fetch_allowed(client):
    """Sec-Fetch-Site: same-origin passes through (no blockade)."""
    resp = await client.get(
        "/api/auth/me",
        headers={"Sec-Fetch-Site": "same-origin"},
    )
    assert resp.status_code != 403


async def test_api_response_defaults_to_no_store(client) -> None:
    """Authenticated JSON must not land in the browser's disk cache."""
    r = await client.get("/api/health")
    assert r.status_code == 200
    assert r.headers["cache-control"] == "no-store"


async def test_non_api_response_gets_no_cache_control_default(client) -> None:
    r = await client.get("/.well-known/security.txt")
    assert r.status_code == 301
    assert "cache-control" not in {k.lower() for k in r.headers}


async def test_mutating_request_without_sec_fetch_header_passes(client):
    """No Sec-Fetch-Site header (older clients) - Origin-check is the fallback."""
    # client fixture sets Origin: http://localhost:5173 (allowed) by default.
    # Without Sec-Fetch-Site, the request must NOT be blocked by the
    # Sec-Fetch-Site check; it falls through to the Origin-check, which passes.
    resp = await client.post(
        "/api/auth/login",
    )
    assert resp.status_code != 403
