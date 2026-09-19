"""Tests for GET /api/diagnostics/request-meta - the trusted-proxy probe."""

import contextlib

import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from waggle.api import auth as auth_api
from waggle.api.deps import db_session
from waggle.auth import sign_session
from waggle.config import get_settings
from waggle.main import create_app

from .conftest import _ensure_dev_user

PATH = "/api/diagnostics/request-meta"


@pytest_asyncio.fixture
async def probe_app(session, monkeypatch):
    """An app with the probe switched on."""
    monkeypatch.setenv("WAGGLE_DRY_RUN", "0")
    monkeypatch.setenv("WAGGLE_DEV_SYNTHETIC_AUTH", "1")
    monkeypatch.setenv("WAGGLE_REQUEST_META_PROBE", "1")
    monkeypatch.setenv("WAGGLE_FORWARDED_ALLOW_IPS", "10.0.0.0/8")
    get_settings.cache_clear()

    await _ensure_dev_user(session)
    await session.commit()

    app = create_app(enable_lifespan=False)

    async def _session_override():
        yield session

    app.dependency_overrides[db_session] = _session_override
    with contextlib.suppress(Exception):
        auth_api.limiter.reset()

    yield app

    app.dependency_overrides.clear()
    get_settings.cache_clear()


def _probe_client(app, *, peer: tuple[str, int] | None = None, authenticated: bool = True):
    transport = ASGITransport(app=app, client=peer) if peer else ASGITransport(app=app)
    client = AsyncClient(transport=transport, base_url="http://testserver")
    if authenticated:
        secret = get_settings().secret_key.get_secret_value()
        client.cookies.set("waggle_session", sign_session(secret, {"sub": "waggle-user"}))
    return client


async def test_absent_when_the_setting_is_off(logged_in_client, monkeypatch, session):
    """Switched off, the route is not mounted, so even a logged-in caller
    gets 404 rather than a 403 that would still confirm it exists."""
    monkeypatch.setenv("WAGGLE_REQUEST_META_PROBE", "0")
    get_settings.cache_clear()
    app = create_app(enable_lifespan=False)

    async def _session_override():
        yield session

    app.dependency_overrides[db_session] = _session_override
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://testserver") as ac:
        ac.cookies.update(logged_in_client.cookies)
        resp = await ac.get(PATH)
    assert resp.status_code == 404


async def test_present_by_default(logged_in_client):
    """On unless switched off: the deployment to read is configured as
    production like every other, so nothing else would mount it there."""
    resp = await logged_in_client.get(PATH)
    assert resp.status_code == 200


def test_the_document_follows_the_setting(monkeypatch):
    """Mounted, the route is a documented operation; unmounted, the document
    does not mention it, which is what keeps the generated frontend types
    stable (devtools.dump_openapi pins the flag off for the same reason)."""
    monkeypatch.setenv("WAGGLE_REQUEST_META_PROBE", "0")
    get_settings.cache_clear()
    assert PATH not in create_app(enable_lifespan=False).openapi()["paths"]

    monkeypatch.setenv("WAGGLE_REQUEST_META_PROBE", "1")
    get_settings.cache_clear()
    operation = create_app(enable_lifespan=False).openapi()["paths"][PATH]["get"]
    assert operation["tags"] == ["diagnostics"]
    assert "429" in operation["responses"]
    assert "operator" in operation["description"]
    get_settings.cache_clear()


async def test_requires_a_session_when_on(probe_app):
    async with _probe_client(probe_app, authenticated=False) as ac:
        resp = await ac.get(PATH)
    assert resp.status_code == 401


async def test_reports_the_chain_of_the_callers_own_request(probe_app):
    async with _probe_client(probe_app, peer=("10.1.2.3", 40000)) as ac:
        resp = await ac.get(
            PATH,
            headers={
                "X-Forwarded-For": "203.0.113.7, 10.1.2.3",
                "X-Forwarded-Proto": "https",
                "X-Forwarded-Host": "waggle.example.nl",
                "X-Real-IP": "203.0.113.7",
            },
        )
    assert resp.status_code == 200
    body = resp.json()
    assert body["x_forwarded_for"] == "203.0.113.7, 10.1.2.3"
    assert body["x_forwarded_for_chain"] == ["203.0.113.7", "10.1.2.3"]
    assert body["x_forwarded_proto"] == "https"
    assert body["x_forwarded_host"] == "waggle.example.nl"
    assert body["x_real_ip"] == "203.0.113.7"
    assert body["forwarded_allow_ips"] == "10.0.0.0/8"
    # The value _ip_hash hashes, before hashing. No uvicorn here, so it is the
    # raw peer: the probe reports what it is handed, it does not re-derive it.
    assert body["client_ip"] == "10.1.2.3"
    assert body["client_port"] == 40000
    assert resp.headers["cache-control"] == "no-store"
    # Only the named fields: nothing from the settings object or other headers.
    assert set(body) == {
        "client_ip",
        "client_port",
        "x_forwarded_for",
        "x_forwarded_for_chain",
        "x_forwarded_proto",
        "x_forwarded_host",
        "x_real_ip",
        "forwarded_allow_ips",
    }


async def test_reports_null_when_the_scope_carries_no_peer(probe_app):
    """A unix-socket peer reaches ASGI with client=None; report that, do not guess."""
    transport = ASGITransport(app=probe_app, client=None)
    async with AsyncClient(transport=transport, base_url="http://testserver") as ac:
        secret = get_settings().secret_key.get_secret_value()
        ac.cookies.set("waggle_session", sign_session(secret, {"sub": "waggle-user"}))
        resp = await ac.get(PATH)
    assert resp.status_code == 200
    assert resp.json()["client_ip"] is None
    assert resp.json()["client_port"] is None


async def test_reports_a_request_without_forwarding_headers(probe_app):
    async with _probe_client(probe_app, peer=("198.51.100.4", 54321)) as ac:
        resp = await ac.get(PATH)
    assert resp.status_code == 200
    body = resp.json()
    assert body["client_ip"] == "198.51.100.4"
    assert body["client_port"] == 54321
    assert body["x_forwarded_for"] is None
    assert body["x_forwarded_for_chain"] == []
