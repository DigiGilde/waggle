"""Tests for GET /api/config - pre-auth feature-flag endpoint."""

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from waggle.config import get_settings
from waggle.main import create_app
from waggle.schemas.config import ConfigResponse


async def test_config_dev_login_available_true(app_with_session):
    """dev_login_available is true when WAGGLE_DEV_SYNTHETIC_AUTH=1 (conftest default)."""
    transport = ASGITransport(app=app_with_session)
    async with AsyncClient(transport=transport, base_url="http://testserver") as ac:
        resp = await ac.get("/api/config")
    assert resp.status_code == 200
    assert resp.json()["dev_login_available"] is True


async def test_config_not_mounted_without_synthetic_auth(monkeypatch, session):
    """With WAGGLE_DEV_SYNTHETIC_AUTH=0 the endpoint is not mounted at all -
    GET /api/config returns 404, not an inert {"dev_login_available": false}.
    The pre-auth login page fail-closes on this 404."""
    monkeypatch.setenv("WAGGLE_DEV_SYNTHETIC_AUTH", "0")
    monkeypatch.setenv("WAGGLE_DRY_RUN", "0")
    get_settings.cache_clear()
    try:
        app = create_app(enable_lifespan=False)
        from waggle.api.deps import db_session

        async def _session_override():
            yield session

        app.dependency_overrides[db_session] = _session_override

        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://testserver") as ac:
            resp = await ac.get("/api/config")
        assert resp.status_code == 404
    finally:
        get_settings.cache_clear()


async def test_config_reachable_without_auth(client):
    """GET /api/config must not require a session cookie."""
    resp = await client.get("/api/config")
    assert resp.status_code == 200
    data = resp.json()
    assert "dev_login_available" in data


@pytest.mark.parametrize("method", ["POST", "PUT", "DELETE"])
async def test_config_only_get(client, method):
    """Non-GET verbs on /api/config return 405."""
    resp = await client.request(method, "/api/config")
    assert resp.status_code == 405


async def test_response_model_drops_a_key_the_handler_adds():
    """Pin the invariant in the module docstring: the ConfigResponse return
    type must strip anything beyond the declared feature flags, even if a future
    change to the handler starts returning more."""
    app = FastAPI()

    @app.get("/api/config")
    async def leaky_config() -> ConfigResponse:
        return {
            "dev_login_available": True,
            "dev_users": [],
            "secret_token": "should-never-leave-the-server",
        }

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://testserver") as ac:
        resp = await ac.get("/api/config")
    assert resp.status_code == 200
    body = resp.json()
    assert "secret_token" not in body
    assert body == {"dev_login_available": True, "dev_users": []}
