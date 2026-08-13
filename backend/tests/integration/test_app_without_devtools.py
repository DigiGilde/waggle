"""The shipped package must build an app without `devtools` on the path.

containers/backend/Containerfile copies `backend/waggle` and `backend/alembic`
and nothing else, so `devtools` does not exist in the production image. Only
create_app's synthetic-auth block imports it, and production cannot enter that
block. These tests simulate the image by making the import fail.
"""

import sys

import pytest
from httpx import ASGITransport, AsyncClient

from waggle.config import get_settings
from waggle.main import create_app


class _BlockDevtools:
    """A meta-path finder that makes `devtools` unimportable."""

    def find_spec(self, fullname, path=None, target=None):
        if fullname == "devtools" or fullname.startswith("devtools."):
            raise ModuleNotFoundError(f"No module named {fullname!r}")
        return


@pytest.fixture
def without_devtools():
    blocked = {name: mod for name, mod in sys.modules.items() if name.split(".")[0] == "devtools"}
    for name in blocked:
        del sys.modules[name]
    finder = _BlockDevtools()
    sys.meta_path.insert(0, finder)
    try:
        yield
    finally:
        sys.meta_path.remove(finder)
        sys.modules.update(blocked)


async def test_app_builds_and_serves_without_devtools(monkeypatch, session, without_devtools):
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
            assert (await ac.get("/api/health")).status_code == 200
            # The dev-only route came from devtools, so it is absent - the same
            # 404 a production deployment gives.
            assert (await ac.get("/api/config")).status_code == 404
    finally:
        get_settings.cache_clear()


async def test_synthetic_auth_needs_devtools(monkeypatch, without_devtools):
    """The inverse, to prove the fixture bites: with the flag on, create_app
    does reach the import, so a green test above means the flag-off path never
    touches devtools rather than that the block was ineffective."""
    monkeypatch.setenv("WAGGLE_DEV_SYNTHETIC_AUTH", "1")
    get_settings.cache_clear()
    try:
        with pytest.raises(ModuleNotFoundError, match="devtools"):
            create_app(enable_lifespan=False)
    finally:
        get_settings.cache_clear()
