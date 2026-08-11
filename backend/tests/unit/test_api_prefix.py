"""Every route the app mounts sits under API_URL_PREFIX, or is named here.

A deployment routes only that prefix to this service, so a router that forgets
it answers locally and 404s in production. Nothing else in the suite notices:
the tests call whatever path the router happens to have.
"""

import pytest
from fastapi import APIRouter
from fastapi.routing import iter_route_contexts

from waggle.config import API_URL_PREFIX, get_settings
from waggle.main import create_app

# The routes that are outside the API on purpose. Each one is a path someone
# else fixes: a client typing a URL, an RFC, or the browser loading the SPA.
OUTSIDE_THE_API = {
    # RFC 9116 puts the file at exactly this path.
    "/.well-known/security.txt",
    # The frontend bundle's own mount, and the catch-all that serves index.html
    # for every deep link the SPA router owns.
    "/assets",
    "/{full_path:path}",
}


@pytest.fixture
def app(tmp_path, monkeypatch):
    # A static dir so the SPA catch-all and the /assets mount exist here too;
    # they are the exceptions this test is about, and a run without them would
    # pass while never seeing them.
    static_dir = tmp_path / "frontend"
    (static_dir / "assets").mkdir(parents=True)
    (static_dir / "index.html").write_text("<html></html>")
    monkeypatch.setenv("WAGGLE_STATIC_DIR", str(static_dir))
    # Dev-only routers are mounted behind this flag, and they can drift too.
    monkeypatch.setenv("WAGGLE_DEV_SYNTHETIC_AUTH", "1")
    get_settings.cache_clear()
    yield create_app(enable_lifespan=False)
    get_settings.cache_clear()


def _paths(app) -> list[str]:
    # iter_route_contexts resolves the prefix of every included router, which
    # app.routes on its own does not: it holds unresolved router objects.
    return sorted({ctx.path for ctx in iter_route_contexts(app.routes) if ctx.path})


def _strays(app) -> list[str]:
    return [
        path
        for path in _paths(app)
        if not path.startswith(f"{API_URL_PREFIX}/") and path not in OUTSIDE_THE_API
    ]


def test_the_walk_reaches_every_kind_of_route(app):
    # Without this, a walk that silently returns nothing would make the check
    # below pass forever. One route of each kind that could go missing.
    paths = _paths(app)
    assert f"{API_URL_PREFIX}/cards" in paths  # a plain router
    assert f"{API_URL_PREFIX}/health" in paths  # include_in_schema=False
    assert f"{API_URL_PREFIX}/auth/dev-switch" in paths  # dev-only router
    assert f"{API_URL_PREFIX}/messages" in paths  # path written on the route itself
    assert f"{API_URL_PREFIX}/openapi.json" in paths  # mounted by FastAPI
    assert set(paths) >= OUTSIDE_THE_API


def test_every_route_is_under_the_api_prefix(app):
    assert _strays(app) == []


def test_a_route_outside_the_prefix_is_caught(app):
    # The check above is only worth having if it fails on the mistake it
    # guards: a router mounted without the prefix.
    forgetful = APIRouter()

    @forgetful.get("/forgot-the-prefix")
    async def handler() -> None: ...

    app.include_router(forgetful)

    assert _strays(app) == ["/forgot-the-prefix"]
