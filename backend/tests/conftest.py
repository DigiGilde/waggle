"""Pytest fixtures: test settings + async Postgres engine, one schema per worker."""

import asyncio
import base64
import contextlib
import hashlib
import os
import re
import secrets
import tempfile
import uuid
from collections.abc import AsyncIterator
from pathlib import Path

import pytest
import pytest_asyncio
from sqlalchemy import select, text

# Settings env must be set before importing our modules (BaseSettings reads on init).
os.environ.setdefault("WAGGLE_ENVIRONMENT", "test")
os.environ.setdefault(
    "WAGGLE_SECRET_KEY",
    base64.urlsafe_b64encode(secrets.token_bytes(32)).decode("ascii").rstrip("="),
)
# Tests run on Postgres only. A schema per checkout per xdist worker keeps
# parallel runs isolated and puts both the request-path engine and Alembic on a
# non-public search_path, which is what a deployment setting DATABASE_SCHEMA gets.
_DEFAULT_TEST_DSN = "postgresql+asyncpg://waggle:waggle@localhost:5432/waggle"
os.environ.setdefault("WAGGLE_DATABASE_URL", _DEFAULT_TEST_DSN)


def schema_name_for(root: Path, worker: str) -> str:
    """Schema name for a checkout at `root` running under xdist `worker`.

    The path digest is what keeps two worktrees apart: they share the default
    DSN and often the same directory name, and the session fixture ends in
    DROP SCHEMA CASCADE.
    """
    slug = re.sub(r"[^a-z0-9]+", "_", root.name.lower()).strip("_")[:20]
    digest = hashlib.sha256(str(root).encode()).hexdigest()[:8]
    return f"test_{slug}_{digest}_{worker}" if slug else f"test_{digest}_{worker}"


_CHECKOUT_ROOT = Path(__file__).resolve().parents[2]


def test_schema_name() -> str:
    return schema_name_for(_CHECKOUT_ROOT, os.environ.get("PYTEST_XDIST_WORKER", "gw0"))


os.environ["DATABASE_SCHEMA"] = test_schema_name()
# Pin allowed-origins so the integration TestClient's "Origin: localhost:5173"
# header is accepted regardless of whatever .env the developer's checkout
# carries. Without this, anyone with a non-default WAGGLE_ALLOWED_ORIGINS in
# their .env sees every mutating-verb test fail with a 403.
os.environ["WAGGLE_ALLOWED_ORIGINS"] = "http://localhost:5173,http://testserver"
# Enable synthetic-dev-user fallback so existing tests (which use the legacy
# {"sub": "waggle-user"} cookie shape) continue to work without Keycloak.
os.environ.setdefault("WAGGLE_DEV_SYNTHETIC_AUTH", "1")


# The SSRF guard resolves the base_url host and rejects a name that does not
# resolve, so the suite's stand-in servers (chat.example.com, mm.example, ...)
# would all be rejected and the run would depend on DNS. Fake the resolver:
# every name answers with one public address. `localhost` keeps real
# resolution because tests assert it is refused, and an IP literal never
# reaches this seam. Unit tests for the guard itself override this again.
_OFFLINE_RESOLVED_ADDRESS = "93.184.216.34"
_RESOLVE_FOR_REAL = {"localhost"}


def _install_offline_resolver() -> None:
    import socket

    from waggle import security as _security

    real_getaddrinfo = _security._getaddrinfo

    def _fake_getaddrinfo(host, port, *args, **kwargs):
        if host in _RESOLVE_FOR_REAL:
            return real_getaddrinfo(host, port, *args, **kwargs)
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (_OFFLINE_RESOLVED_ADDRESS, port or 0))]

    _security._getaddrinfo = _fake_getaddrinfo


_install_offline_resolver()


@pytest.fixture(scope="session")
def event_loop():
    loop = asyncio.new_event_loop()
    yield loop
    loop.close()


@pytest_asyncio.fixture
async def session() -> AsyncIterator:
    from waggle.config import get_settings
    from waggle.db import get_engine, get_session_factory, reset_engine_for_tests
    from waggle.models import Base

    get_settings.cache_clear()
    reset_engine_for_tests()

    schema = test_schema_name()
    engine = get_engine()

    # search_path may point at a schema that does not exist yet; Postgres
    # tolerates that, so the CREATE SCHEMA can run over the same connection.
    async with engine.begin() as conn:
        await conn.execute(text(f'CREATE SCHEMA IF NOT EXISTS "{schema}"'))
        await conn.run_sync(Base.metadata.create_all)

    factory = get_session_factory()
    async with factory() as s:
        yield s

    async with engine.begin() as conn:
        await conn.execute(text(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE'))
    await engine.dispose()
    reset_engine_for_tests()


@pytest_asyncio.fixture
async def user_id(session) -> uuid.UUID:
    """Provides the synthetic dev-user id, creating it if absent.

    Use this fixture in unit tests that call service functions requiring a
    user_id parameter.
    """
    from waggle.config import DEV_SYNTHETIC_EMAIL, DEV_SYNTHETIC_OIDC_SUB
    from waggle.models import User
    from waggle.models.base import utcnow

    existing = (
        await session.execute(select(User).where(User.oidc_sub == DEV_SYNTHETIC_OIDC_SUB))
    ).scalar_one_or_none()
    if existing is not None:
        return existing.id
    user = User(
        oidc_sub=DEV_SYNTHETIC_OIDC_SUB,
        email=DEV_SYNTHETIC_EMAIL,
        terms_accepted_at=utcnow(),
        terms_version=1,
    )
    session.add(user)
    await session.flush()
    return user.id


@pytest.fixture(autouse=True)
def _isolate_process_tempdir(monkeypatch):
    """Undo any startup that moved tempfile.tempdir onto a test data_dir.

    configure_upload_tmpdir sets it process-wide, so without this a lifespan test
    leaves every later test's temp files pointing into a tmp_path pytest deletes.
    """
    monkeypatch.setattr(tempfile, "tempdir", tempfile.tempdir)


@pytest.fixture(autouse=True)
def _clear_mm_label_caches():
    """Channel/team labels are cached per process, not per client, so without
    this a test that warms one channel id silently answers for the next test
    using the same id - including one asserting a 401."""
    from waggle.api.mm_avatar import reset_avatar_failure_cache
    from waggle.integrations.mattermost import reset_channel_caches

    reset_channel_caches()
    reset_avatar_failure_cache()
    yield
    reset_channel_caches()
    reset_avatar_failure_cache()


@pytest.fixture(autouse=True)
def _clear_mm_client_factory():
    """The dev-mock factory is process-level, so a test that installs it would
    hand every later test a fake Mattermost."""
    from waggle.integrations import set_client_factory

    yield
    set_client_factory(None)


@pytest.fixture
def dev_mm_mock():
    """What create_app does when WAGGLE_DEV_MM_MOCK is on. Setting the flag is
    not enough: nothing in the request path reads it."""
    from devtools.mattermost_dev import install

    install()


@pytest.fixture
def secret_key_bytes() -> bytes:
    return os.environ["WAGGLE_SECRET_KEY"].encode("ascii")


# ---------------------------------------------------------------------------
# Detach a row across an enforced foreign-key boundary (e.g. delete the User
# row but keep its OidcSession around to drive a deps.py:113 "user not found"
# code path). Requires the test role to be SUPERUSER; the CI job grants that.
# ---------------------------------------------------------------------------


@contextlib.asynccontextmanager
async def fk_checks_disabled(session):
    """Context manager that disables FK enforcement on the current session.

    Usage:
        async with fk_checks_disabled(session):
            await session.execute(text("DELETE FROM users WHERE id = :uid"), ...)
            await session.commit()

    SET is session-scoped, not transaction-scoped: the restoring SET runs in a
    fresh implicit transaction, so a rollback would hand a connection with FK
    triggers still off back to the pool. Contained today only because the
    session fixture disposes the engine per test - a TRUNCATE-based fixture
    that reuses connections would lose that containment.
    """
    await session.execute(text("SET session_replication_role = 'replica'"))
    try:
        yield
    finally:
        await session.execute(text("SET session_replication_role = 'origin'"))


def app_with_every_optional_router():
    """`create_app` with the flag-gated routers mounted.

    A test that describes the OpenAPI document has to see every operation the
    app can serve, not only the ones this environment happens to mount, or a
    route behind a flag ships undescribed. Restores the environment afterwards
    and drops the cached Settings with it.
    """
    from waggle.config import get_settings
    from waggle.main import create_app

    previous = os.environ.get("WAGGLE_REQUEST_META_PROBE")
    os.environ["WAGGLE_REQUEST_META_PROBE"] = "1"
    get_settings.cache_clear()
    try:
        return create_app(enable_lifespan=False)
    finally:
        if previous is None:
            del os.environ["WAGGLE_REQUEST_META_PROBE"]
        else:
            os.environ["WAGGLE_REQUEST_META_PROBE"] = previous
        get_settings.cache_clear()
