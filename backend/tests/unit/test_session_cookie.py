"""The `__Host-` prefix on the session cookie, and the attributes it demands.

Waggle shares rijksapp.nl with sibling applications, so without the prefix any
of them can set `waggle_session` for the parent domain and the browser hands
us two cookies of the same name (cookie tossing / forced login).
"""

from __future__ import annotations

import pytest
from fastapi import Response
from starlette.requests import Request

from waggle.api.session_cookie import clear_session_cookie, read_session_cookie, set_session_cookie
from waggle.config import Settings


def _settings(environment: str) -> Settings:
    return Settings(environment=environment)


def test_production_uses_the_host_prefix() -> None:
    s = _settings("production")
    assert s.cookie_secure is True
    assert s.cookie_name == "__Host-waggle_session"


@pytest.mark.parametrize("environment", ["development", "test"])
def test_dev_keeps_the_bare_name(environment: str) -> None:
    """The prefix requires Secure, which plain HTTP on localhost cannot set."""
    s = _settings(environment)
    assert s.cookie_secure is False
    assert s.cookie_name == "waggle_session"


def test_the_pkce_state_cookie_uses_the_host_prefix_in_production() -> None:
    """Tossing this one is worse than tossing the session cookie: a sibling
    that plants its own state and PKCE verifier walks the victim through the
    callback into the attacker's account."""
    assert _settings("production").oidc_state_cookie_name == "__Host-waggle_oidc_state"


@pytest.mark.parametrize("environment", ["development", "test"])
def test_the_pkce_state_cookie_keeps_the_bare_name_in_dev(environment: str) -> None:
    assert _settings(environment).oidc_state_cookie_name == "waggle_oidc_state"


def test_a_duplicate_cookie_name_wins_the_parse() -> None:
    """Why the prefix is the fix and not a nicety: a sibling that sets the
    same name for the parent domain produces two cookies in one header, and
    the parser hands the middleware the last one. A `__Host-` name cannot be
    set for a parent domain at all, so the collision never forms."""
    both = "waggle_oidc_state=victim-state; waggle_oidc_state=attacker-state"
    assert _request(both).cookies["waggle_oidc_state"] == "attacker-state"

    prefixed = "__Host-waggle_oidc_state=victim-state; waggle_oidc_state=attacker-state"
    assert _request(prefixed).cookies["__Host-waggle_oidc_state"] == "victim-state"


async def test_session_middleware_meets_every_prefix_precondition() -> None:
    """The name is only half of it: the browser refuses a `__Host-` cookie
    that is not Secure, Path=/ and Domain-less. SessionMiddleware writes the
    header itself, so assert on what it actually emits."""
    from httpx import ASGITransport, AsyncClient
    from starlette.applications import Starlette
    from starlette.middleware.sessions import SessionMiddleware
    from starlette.responses import PlainTextResponse
    from starlette.routing import Route

    s = _settings("production")

    async def endpoint(request):
        request.session["state"] = "x"
        return PlainTextResponse("ok")

    app = Starlette(routes=[Route("/", endpoint)])
    app.add_middleware(
        SessionMiddleware,
        secret_key="unit-test-key",
        session_cookie=s.oidc_state_cookie_name,
        max_age=600,
        same_site="lax",
        https_only=s.cookie_secure,
    )
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as c:
        r = await c.get("/")

    header = r.headers["set-cookie"]
    assert header.startswith("__Host-waggle_oidc_state=")
    assert "secure" in header.lower()
    assert "path=/" in header.lower()
    assert "domain" not in header.lower()
    assert "httponly" in header.lower()


def _set_cookie_header(response: Response) -> str:
    return response.headers["set-cookie"]


def test_setting_the_cookie_satisfies_every_prefix_precondition() -> None:
    s = _settings("production")
    response = Response()
    set_session_cookie(response, s, "signed-value")
    header = _set_cookie_header(response)
    assert header.startswith("__Host-waggle_session=signed-value")
    assert "Secure" in header
    assert "Path=/" in header
    assert "Domain" not in header
    assert "HttpOnly" in header
    assert "SameSite=lax" in header


def test_clearing_the_cookie_keeps_secure() -> None:
    """A clear that drops Secure is refused for a `__Host-` name, and the
    browser keeps the cookie: logout would not log anyone out."""
    s = _settings("production")
    response = Response()
    clear_session_cookie(response, s)
    header = _set_cookie_header(response)
    assert header.startswith("__Host-waggle_session=")
    assert "Secure" in header
    assert "Path=/" in header
    assert "Domain" not in header


def test_clearing_the_cookie_in_dev_stays_insecure() -> None:
    s = _settings("development")
    response = Response()
    clear_session_cookie(response, s)
    header = _set_cookie_header(response)
    assert header.startswith("waggle_session=")
    assert "Secure" not in header


def _request(cookie_header: str) -> Request:
    return Request(
        {
            "type": "http",
            "headers": [(b"cookie", cookie_header.encode())],
        }
    )


def test_reading_the_cookie_follows_the_environment() -> None:
    header = "waggle_session=dev-value; __Host-waggle_session=prod-value"
    assert read_session_cookie(_request(header), _settings("production")) == "prod-value"
    assert read_session_cookie(_request(header), _settings("development")) == "dev-value"
