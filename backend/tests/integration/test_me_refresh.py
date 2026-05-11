"""Integration tests for /api/auth/me with OIDC session refresh-on-demand."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select

from waggle.auth import sign_session
from waggle.config import get_settings
from waggle.crypto import decrypt_oidc_token, encrypt_oidc_token
from waggle.models import OidcSession


@pytest.fixture
def settings():
    return get_settings()


async def _make_oidc_session(session, user, expires_delta: timedelta) -> OidcSession:
    """Helper: create an OidcSession with tokens expiring at now() + expires_delta."""

    settings = get_settings()
    secret_key = settings.secret_key.get_secret_value()
    oidc_session = OidcSession(
        user_id=user.id,
        refresh_token_encrypted=encrypt_oidc_token("original-refresh-token", secret_key),
        access_token_encrypted=encrypt_oidc_token("original-access-token", secret_key),
        id_token_encrypted=encrypt_oidc_token("original-id-token", secret_key),
        expires_at=datetime.now(UTC) + expires_delta,
    )
    session.add(oidc_session)
    await session.flush()
    return oidc_session


async def test_me_triggers_refresh_when_near_expiry(
    app_with_session, session, oidc_user, monkeypatch
):
    """Access token expiring in 30s -> /me triggers refresh, updates expires_at."""
    oidc_session = await _make_oidc_session(session, oidc_user, timedelta(seconds=30))
    await session.commit()

    new_expires_at_approx = datetime.now(UTC) + timedelta(seconds=600)

    mock_token_response = {
        "access_token": "new-access-token",
        "refresh_token": "new-refresh-token",
        "id_token": "new-id-token",
        "expires_in": 600,
    }

    settings_obj = get_settings()
    cookie = sign_session(
        settings_obj.secret_key.get_secret_value(),
        {"user_id": oidc_user.id, "oidc_session_id": oidc_session.id},
    )

    # Patch oidc metadata + httpx call to return a successful refresh response.
    mock_metadata = {
        "token_endpoint": "https://keycloak.example.com/realms/waggle/protocol/openid-connect/token",
    }

    # Configure OIDC issuer so the refresh path is triggered.
    monkeypatch.setenv("WAGGLE_OIDC_ISSUER", "https://keycloak.example.com/realms/waggle")
    get_settings.cache_clear()

    with (
        patch(
            "waggle.integrations.oidc.get_oidc_metadata",
            new_callable=AsyncMock,
            return_value=mock_metadata,
        ),
        patch("waggle.services.auth_service.httpx.AsyncClient") as mock_http_class,
    ):
        mock_resp = AsyncMock()
        mock_resp.status_code = 200
        mock_resp.is_success = True
        mock_resp.json = MagicMock(return_value=mock_token_response)
        mock_http_client = AsyncMock()
        mock_http_client.__aenter__ = AsyncMock(return_value=mock_http_client)
        mock_http_client.__aexit__ = AsyncMock(return_value=None)
        mock_http_client.post = AsyncMock(return_value=mock_resp)
        mock_http_class.return_value = mock_http_client

        async with AsyncClient(
            transport=ASGITransport(app=app_with_session),
            base_url="http://testserver",
            headers={"Origin": "http://localhost:5173"},
            cookies={"waggle_session": cookie},
        ) as c:
            r = await c.get("/api/auth/me")

    # Clean up settings override.
    monkeypatch.delenv("WAGGLE_OIDC_ISSUER", raising=False)
    get_settings.cache_clear()

    assert r.status_code == 200
    data = r.json()
    assert data["authenticated"] is True
    assert data["user_id"] == oidc_user.id

    # Verify session was updated in DB.
    await session.refresh(oidc_session)
    # SQLite stores datetimes as naive; normalize for comparison.
    db_expires = oidc_session.expires_at
    if db_expires.tzinfo is None:
        db_expires = db_expires.replace(tzinfo=UTC)
    assert db_expires > new_expires_at_approx - timedelta(seconds=60)
    new_access = decrypt_oidc_token(
        oidc_session.access_token_encrypted, settings_obj.secret_key.get_secret_value()
    )
    assert new_access == "new-access-token"


async def test_me_returns_401_on_invalid_grant(app_with_session, session, oidc_user, monkeypatch):
    """Keycloak returns invalid_grant -> OidcSession deleted, 401 returned."""
    oidc_session = await _make_oidc_session(session, oidc_user, timedelta(seconds=30))
    await session.commit()
    session_id = oidc_session.id

    settings_obj = get_settings()
    cookie = sign_session(
        settings_obj.secret_key.get_secret_value(),
        {"user_id": oidc_user.id, "oidc_session_id": oidc_session.id},
    )

    mock_metadata = {
        "token_endpoint": "https://keycloak.example.com/realms/waggle/protocol/openid-connect/token",
    }

    monkeypatch.setenv("WAGGLE_OIDC_ISSUER", "https://keycloak.example.com/realms/waggle")
    get_settings.cache_clear()

    with (
        patch(
            "waggle.integrations.oidc.get_oidc_metadata",
            new_callable=AsyncMock,
            return_value=mock_metadata,
        ),
        patch("waggle.services.auth_service.httpx.AsyncClient") as mock_http_class,
    ):
        mock_resp = AsyncMock()
        mock_resp.status_code = 400
        mock_resp.headers = {"content-type": "application/json"}
        mock_resp.json = MagicMock(return_value={"error": "invalid_grant"})
        mock_http_client = AsyncMock()
        mock_http_client.__aenter__ = AsyncMock(return_value=mock_http_client)
        mock_http_client.__aexit__ = AsyncMock(return_value=None)
        mock_http_client.post = AsyncMock(return_value=mock_resp)
        mock_http_class.return_value = mock_http_client

        async with AsyncClient(
            transport=ASGITransport(app=app_with_session),
            base_url="http://testserver",
            headers={"Origin": "http://localhost:5173"},
            cookies={"waggle_session": cookie},
        ) as c:
            r = await c.get("/api/auth/me")

    monkeypatch.delenv("WAGGLE_OIDC_ISSUER", raising=False)
    get_settings.cache_clear()

    assert r.status_code == 401

    # Verify the OidcSession row was deleted.
    result = await session.execute(select(OidcSession).where(OidcSession.id == session_id))
    assert result.scalar_one_or_none() is None


async def test_me_no_refresh_when_session_fresh(app_with_session, session, oidc_user):
    """Access token expiring in 1h -> /me skips refresh."""
    oidc_session = await _make_oidc_session(session, oidc_user, timedelta(hours=1))
    await session.commit()

    settings_obj = get_settings()
    cookie = sign_session(
        settings_obj.secret_key.get_secret_value(),
        {"user_id": oidc_user.id, "oidc_session_id": oidc_session.id},
    )

    async with AsyncClient(
        transport=ASGITransport(app=app_with_session),
        base_url="http://testserver",
        headers={"Origin": "http://localhost:5173"},
        cookies={"waggle_session": cookie},
    ) as c:
        r = await c.get("/api/auth/me")

    # OIDC not configured in test env -> should still return 200 (no refresh attempted).
    assert r.status_code == 200
    assert r.json()["user_id"] == oidc_user.id
