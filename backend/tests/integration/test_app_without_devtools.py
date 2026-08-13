"""The shipped package must build an app without `devtools` on the path.

containers/backend/Containerfile copies `backend/waggle` and `backend/alembic`
and nothing else, so `devtools` does not exist in the production image. Three
places import it - create_app's synthetic-auth block (config, dev-auth and
dev-settings routes), the Mattermost-mock branch in deps/scheduled_runner, and
the synthetic-user bootstrap in sync_runner - and production can enter none of
them, because create_app vetoes both flags. These tests simulate the image by
making the import fail.

Each consumer gets a pair: one test that the flag-off path never touches
devtools, and its inverse proving the block actually bites. A green test without
its inverse would equally well mean the fixture did nothing.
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


async def test_mm_mock_needs_devtools(session, without_devtools):
    """The same inverse for the mock, the second consumer of devtools: with the
    flag on and the package absent, resolving a client raises instead of quietly
    handing back a real Mattermost client."""
    from waggle.api.deps import get_mm_client_for_card
    from waggle.crypto import encrypt_token
    from waggle.models import ConnectedAccount, User

    user = User(oidc_sub="kc-no-devtools", email="nodev@example.com")
    session.add(user)
    await session.flush()

    s = get_settings().model_copy(update={"dev_mm_mock": True})
    acct = ConnectedAccount(
        user_id=user.id,
        provider="mattermost",
        base_url="https://chat.example.com",
        token_encrypted=encrypt_token("plaintext-mm-token", s.secret_key.get_secret_value()),
        meta={},
        status="ok",
    )
    session.add(acct)
    await session.flush()

    with pytest.raises(ModuleNotFoundError, match="devtools"):
        await get_mm_client_for_card(session, s, user.id, acct.id)


async def test_schema_bootstrap_needs_devtools(monkeypatch, without_devtools):
    """The third consumer: _ensure_schema inserts the synthetic dev-user through
    devtools. With the flag on and the package absent it raises, so a production
    image cannot quietly create a user nobody authenticated as."""
    from waggle import sync_runner

    monkeypatch.setenv("WAGGLE_DEV_SYNTHETIC_AUTH", "1")
    get_settings.cache_clear()

    async def _no_migrations() -> None:
        return None

    monkeypatch.setattr(sync_runner, "_run_migrations", _no_migrations)
    try:
        with pytest.raises(ModuleNotFoundError, match="devtools"):
            await sync_runner._ensure_schema()
    finally:
        get_settings.cache_clear()


async def test_schema_bootstrap_skips_devtools_when_flag_is_off(monkeypatch, without_devtools):
    """And the flag-off half of that pair: migrations run, devtools is never
    reached, so the production path completes with the package absent."""
    from waggle import sync_runner

    monkeypatch.setenv("WAGGLE_DEV_SYNTHETIC_AUTH", "0")
    get_settings.cache_clear()
    ran = []

    async def _no_migrations() -> None:
        ran.append(True)

    monkeypatch.setattr(sync_runner, "_run_migrations", _no_migrations)
    try:
        await sync_runner._ensure_schema()
        assert ran == [True]
    finally:
        get_settings.cache_clear()
