"""The request path asks Keycloak whether a session still stands."""

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import select

from waggle.config import get_settings
from waggle.models import OidcSession


class FakeHttp:
    def __init__(self, outcome):
        self.outcome = outcome
        self.calls: list[str] = []

    async def post(self, url, data=None, timeout=None):  # noqa: ASYNC109 - the httpx client's signature
        self.calls.append(url)
        if isinstance(self.outcome, Exception):
            raise self.outcome
        return self.outcome


def token_response(status_code: int, body: dict) -> httpx.Response:
    return httpx.Response(status_code, json=body, request=httpx.Request("POST", "https://kc/t"))


@pytest_asyncio.fixture
async def keycloak(monkeypatch):
    """Configure OIDC on this instance and stub the token endpoint."""
    from waggle.integrations import oidc as oidc_integration

    monkeypatch.setenv("WAGGLE_OIDC_ISSUER", "https://keycloak.example/realms/waggle")
    monkeypatch.setenv("WAGGLE_OIDC_CLIENT_ID", "waggle")
    monkeypatch.setenv("WAGGLE_OIDC_CLIENT_SECRET", "client-secret")
    get_settings.cache_clear()

    async def metadata(_settings):
        return {"token_endpoint": "https://keycloak.example/token"}

    monkeypatch.setattr(oidc_integration, "get_oidc_metadata", metadata)

    def install(outcome) -> FakeHttp:
        http = FakeHttp(outcome)
        monkeypatch.setattr(oidc_integration, "get_http_client", lambda: http)
        return http

    yield install
    get_settings.cache_clear()


@pytest.mark.asyncio
@pytest.mark.parametrize("path", ["/api/auth/me", "/api/cards"])
async def test_a_disabled_user_is_refused(logged_in_oidc_client, keycloak, path):
    http = keycloak(token_response(400, {"error": "invalid_grant"}))
    resp = await logged_in_oidc_client.get(path)
    assert resp.status_code == 401
    assert http.calls == ["https://keycloak.example/token"]


@pytest.mark.asyncio
@pytest.mark.parametrize("path", ["/api/auth/me", "/api/cards"])
async def test_an_unreachable_keycloak_keeps_the_user_in(logged_in_oidc_client, keycloak, path):
    keycloak(httpx.ConnectError("no route"))
    resp = await logged_in_oidc_client.get(path)
    assert resp.status_code == 200


@pytest.mark.asyncio
async def test_the_interval_throttles_the_calls(logged_in_oidc_client, keycloak):
    http = keycloak(token_response(200, {"access_token": "new"}))
    for _ in range(3):
        assert (await logged_in_oidc_client.get("/api/auth/me")).status_code == 200
    assert len(http.calls) == 1


@pytest.mark.asyncio
async def test_a_long_outage_refuses_without_ending_the_session(
    logged_in_oidc_client, keycloak, monkeypatch, session
):
    """Grace zero stands in for an outage that has outlasted the window."""
    monkeypatch.setenv("WAGGLE_OIDC_REVALIDATE_GRACE_SECONDS", "0")
    get_settings.cache_clear()
    keycloak(httpx.ConnectError("no route"))

    resp = await logged_in_oidc_client.get("/api/auth/me")
    assert resp.status_code == 503
    assert len((await session.execute(select(OidcSession))).scalars().all()) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("path", ["/api/auth/me", "/api/cards"])
async def test_a_synthetic_dev_session_never_calls_out(logged_in_client, keycloak, path):
    http = keycloak(token_response(400, {"error": "invalid_grant"}))
    resp = await logged_in_client.get(path)
    assert resp.status_code == 200
    assert http.calls == []
