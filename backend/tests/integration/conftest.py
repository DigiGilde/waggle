"""Integration test fixtures - TestClient + dep-overrides for auth + session."""

import contextlib

import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select

from waggle.api import auth as auth_api
from waggle.api.deps import db_session
from waggle.auth import sign_session
from waggle.config import DEV_SYNTHETIC_EMAIL, DEV_SYNTHETIC_OIDC_SUB, get_settings
from waggle.main import create_app
from waggle.models import OidcSession, User
from waggle.models.base import utcnow


async def _ensure_dev_user(session) -> User:
    """Create the synthetic dev-user if not yet present.

    In production this is done by _ensure_schema() during lifespan startup,
    but tests run with enable_lifespan=False so we do it here instead.
    """
    existing = (
        await session.execute(select(User).where(User.oidc_sub == DEV_SYNTHETIC_OIDC_SUB))
    ).scalar_one_or_none()
    if existing is not None:
        return existing
    user = User(
        oidc_sub=DEV_SYNTHETIC_OIDC_SUB,
        email=DEV_SYNTHETIC_EMAIL,
        terms_accepted_at=utcnow(),
        terms_version=1,
    )
    session.add(user)
    await session.flush()
    return user


@pytest_asyncio.fixture
async def app_with_session(session, monkeypatch):
    # Production fail-safe defaults to dry-run ON; integration tests stub the
    # Mattermost client so real writes are not at risk. Explicit opt-in to
    # write-paths; individual tests can re-enable dry-run via monkeypatch.
    monkeypatch.setenv("WAGGLE_DRY_RUN", "0")
    # Ensure synthetic-auth is enabled for all integration tests.
    monkeypatch.setenv("WAGGLE_DEV_SYNTHETIC_AUTH", "1")
    get_settings.cache_clear()

    # Ensure the synthetic dev-user exists so require_user() can resolve it.
    await _ensure_dev_user(session)
    await session.commit()

    app = create_app(enable_lifespan=False)

    async def _session_override():
        yield session

    app.dependency_overrides[db_session] = _session_override

    auth_api._reset_lockout_for_tests()
    # Reset rate-limiter between tests.
    with contextlib.suppress(Exception):
        auth_api.limiter.reset()

    yield app

    app.dependency_overrides.clear()
    get_settings.cache_clear()


@pytest_asyncio.fixture
async def client(app_with_session):
    transport = ASGITransport(app=app_with_session)
    async with AsyncClient(
        transport=transport,
        base_url="http://testserver",
        headers={"Origin": "http://localhost:5173"},
    ) as ac:
        yield ac


@pytest_asyncio.fixture
async def logged_in_client(client, app_with_session):
    """Client with a synthetic-dev waggle_session cookie set.

    Signs a legacy {"sub": "waggle-user"} cookie (accepted when
    WAGGLE_DEV_SYNTHETIC_AUTH=1) so all existing integration tests
    continue to work without a real Keycloak instance.
    """
    settings = get_settings()
    token = sign_session(settings.secret_key.get_secret_value(), {"sub": "waggle-user"})
    client.cookies.set("waggle_session", token)
    yield client
    client.cookies.clear()


# ---------------------------------------------------------------------------
# Fixture for OIDC-flow integration tests
# ---------------------------------------------------------------------------


@pytest_asyncio.fixture
async def oidc_user(session) -> User:
    """A real (non-synthetic) User with accepted terms."""
    user = User(
        oidc_sub="test-oidc-sub-001",
        email="testuser@example.com",
        terms_accepted_at=utcnow(),
        terms_version=1,
    )
    session.add(user)
    await session.flush()
    return user


@pytest_asyncio.fixture
async def oidc_user_no_terms(session) -> User:
    """A real User who has NOT yet accepted terms."""
    user = User(
        oidc_sub="test-oidc-sub-002",
        email="newuser@example.com",
        terms_accepted_at=None,
        terms_version=None,
    )
    session.add(user)
    await session.flush()
    return user


@pytest_asyncio.fixture
async def oidc_session_for_user(session, oidc_user) -> OidcSession:
    """An OidcSession for oidc_user with tokens far in the future."""
    from datetime import UTC, datetime, timedelta

    from waggle.config import get_settings
    from waggle.crypto import encrypt_oidc_token

    settings = get_settings()
    secret_key = settings.secret_key.get_secret_value()
    expires_at = datetime.now(UTC) + timedelta(hours=1)

    oidc_session = OidcSession(
        user_id=oidc_user.id,
        refresh_token_encrypted=encrypt_oidc_token("test-refresh-token", secret_key),
        access_token_encrypted=encrypt_oidc_token("test-access-token", secret_key),
        id_token_encrypted=encrypt_oidc_token("test-id-token", secret_key),
        expires_at=expires_at,
    )
    session.add(oidc_session)
    await session.flush()
    return oidc_session


@pytest_asyncio.fixture
async def logged_in_oidc_client(client, oidc_user, oidc_session_for_user) -> AsyncClient:
    """Client logged in as oidc_user via the new OIDC cookie shape."""
    settings = get_settings()
    token = sign_session(
        settings.secret_key.get_secret_value(),
        {"user_id": str(oidc_user.id), "oidc_session_id": str(oidc_session_for_user.id)},
    )
    client.cookies.set("waggle_session", token)
    yield client
    client.cookies.clear()


@pytest_asyncio.fixture
async def oidc_session_for_user_no_terms(session, oidc_user_no_terms) -> OidcSession:
    """An OidcSession for oidc_user_no_terms (no accepted terms) with tokens far in future."""
    from datetime import UTC, datetime, timedelta

    from waggle.config import get_settings
    from waggle.crypto import encrypt_oidc_token

    settings = get_settings()
    secret_key = settings.secret_key.get_secret_value()
    expires_at = datetime.now(UTC) + timedelta(hours=1)

    oidc_session = OidcSession(
        user_id=oidc_user_no_terms.id,
        refresh_token_encrypted=encrypt_oidc_token("test-refresh-token", secret_key),
        access_token_encrypted=encrypt_oidc_token("test-access-token", secret_key),
        id_token_encrypted=encrypt_oidc_token("test-id-token", secret_key),
        expires_at=expires_at,
    )
    session.add(oidc_session)
    await session.flush()
    return oidc_session
