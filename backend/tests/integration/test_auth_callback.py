"""Integration tests for the OIDC callback flow.

Uses monkeypatch to stub authlib's OAuth client so no real Keycloak is needed.
"""

from __future__ import annotations

import time
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from authlib.jose import JsonWebKey, RSAKey
from authlib.jose import jwt as authlib_jwt
from cryptography.hazmat.backends import default_backend
from cryptography.hazmat.primitives.asymmetric import rsa
from httpx import ASGITransport, AsyncClient

ISSUER = "https://keycloak.example.com/realms/waggle"
CLIENT_ID = "waggle-test"


@pytest.fixture(scope="module")
def rsa_keys():
    private_key = rsa.generate_private_key(
        public_exponent=65537, key_size=2048, backend=default_backend()
    )
    private_jwk = RSAKey.import_key(private_key)
    public_jwk = RSAKey.import_key(private_key.public_key())
    jwks = JsonWebKey.import_key_set({"keys": [public_jwk.as_dict()]})
    return private_jwk, jwks


def _make_id_token(private_jwk, sub: str = "user-sub-123", email: str = "user@example.com") -> str:
    now = int(time.time())
    payload = {
        "iss": ISSUER,
        "sub": sub,
        "aud": CLIENT_ID,
        "exp": now + 300,
        "iat": now,
        "email": email,
    }
    token_bytes = authlib_jwt.encode({"alg": "RS256"}, payload, private_jwk)
    return token_bytes.decode("utf-8") if isinstance(token_bytes, bytes) else token_bytes


async def test_callback_happy_path_new_user_redirects_to_welkom(
    app_with_session, session, rsa_keys, monkeypatch
):
    """New user (no terms) -> callback redirects to /welkom."""
    private_jwk, jwks = rsa_keys
    id_token = _make_id_token(private_jwk, sub="brand-new-user")

    fake_token_data = {
        "id_token": id_token,
        "access_token": "access-abc",
        "refresh_token": "refresh-abc",
        "expires_in": 300,
    }

    with (
        patch("waggle.api.auth.get_oauth") as mock_get_oauth,
        patch("waggle.api.auth.get_jwks", new_callable=AsyncMock) as mock_get_jwks,
        patch("waggle.api.auth.validate_id_token") as mock_validate,
    ):
        mock_oauth = MagicMock()
        mock_oauth.keycloak.authorize_access_token = AsyncMock(return_value=fake_token_data)
        mock_get_oauth.return_value = mock_oauth
        mock_get_jwks.return_value = jwks
        mock_validate.return_value = {
            "sub": "brand-new-user",
            "email": "newuser@example.com",
            "iss": ISSUER,
        }

        async with AsyncClient(
            transport=ASGITransport(app=app_with_session),
            base_url="http://testserver",
            headers={"Origin": "http://localhost:5173"},
        ) as c:
            r = await c.get("/api/auth/callback", follow_redirects=False)

    assert r.status_code == 302
    assert "/welkom" in r.headers["location"]
    assert "waggle_session" in r.cookies


async def test_callback_happy_path_existing_user_redirects_to_root(
    app_with_session, session, oidc_user, rsa_keys, monkeypatch
):
    """Existing user with accepted terms -> callback redirects to /."""
    private_jwk, jwks = rsa_keys
    id_token = _make_id_token(private_jwk, sub=oidc_user.oidc_sub, email=oidc_user.email)

    fake_token_data = {
        "id_token": id_token,
        "access_token": "access-xyz",
        "refresh_token": "refresh-xyz",
        "expires_in": 300,
    }

    with (
        patch("waggle.api.auth.get_oauth") as mock_get_oauth,
        patch("waggle.api.auth.get_jwks", new_callable=AsyncMock) as mock_get_jwks,
        patch("waggle.api.auth.validate_id_token") as mock_validate,
    ):
        mock_oauth = MagicMock()
        mock_oauth.keycloak.authorize_access_token = AsyncMock(return_value=fake_token_data)
        mock_get_oauth.return_value = mock_oauth
        mock_get_jwks.return_value = jwks
        mock_validate.return_value = {
            "sub": oidc_user.oidc_sub,
            "email": oidc_user.email,
            "iss": ISSUER,
        }

        async with AsyncClient(
            transport=ASGITransport(app=app_with_session),
            base_url="http://testserver",
            headers={"Origin": "http://localhost:5173"},
        ) as c:
            r = await c.get("/api/auth/callback", follow_redirects=False)

    assert r.status_code == 302
    # Should redirect to root (not /welkom) since terms are accepted.
    assert "/welkom" not in r.headers["location"]
    assert "waggle_session" in r.cookies


async def test_callback_bad_state_returns_400(app_with_session, monkeypatch):
    """authlib raises on bad/missing state -> 400."""
    with patch("waggle.api.auth.get_oauth") as mock_get_oauth:
        mock_oauth = MagicMock()
        mock_oauth.keycloak.authorize_access_token = AsyncMock(
            side_effect=Exception("MissingTokenError: state mismatch")
        )
        mock_get_oauth.return_value = mock_oauth

        async with AsyncClient(
            transport=ASGITransport(app=app_with_session),
            base_url="http://testserver",
            headers={"Origin": "http://localhost:5173"},
        ) as c:
            r = await c.get("/api/auth/callback")

    assert r.status_code == 400


async def test_callback_invalid_id_token_returns_401(app_with_session, monkeypatch):
    """validate_id_token returns None -> 401."""
    fake_token_data = {
        "id_token": "malformed.token.here",
        "access_token": "access-abc",
        "refresh_token": "refresh-abc",
        "expires_in": 300,
    }

    with (
        patch("waggle.api.auth.get_oauth") as mock_get_oauth,
        patch("waggle.api.auth.get_jwks", new_callable=AsyncMock) as mock_get_jwks,
        patch("waggle.api.auth.validate_id_token") as mock_validate,
    ):
        mock_oauth = MagicMock()
        mock_oauth.keycloak.authorize_access_token = AsyncMock(return_value=fake_token_data)
        mock_get_oauth.return_value = mock_oauth
        mock_get_jwks.return_value = MagicMock()
        mock_validate.return_value = None  # Validation fails.

        async with AsyncClient(
            transport=ASGITransport(app=app_with_session),
            base_url="http://testserver",
            headers={"Origin": "http://localhost:5173"},
        ) as c:
            r = await c.get("/api/auth/callback")

    assert r.status_code == 401


async def test_login_endpoint_returns_501_without_oidc_config(client):
    """GET /api/auth/login returns 501 when OIDC is not configured."""
    r = await client.get("/api/auth/login", follow_redirects=False)
    assert r.status_code == 501


# ---------------------------------------------------------------------------
# _jwks_for_token: refetch exactly once on a kid-miss (Keycloak key rotation)
# ---------------------------------------------------------------------------


async def test_jwks_for_token_refetches_on_kid_miss():
    from waggle.api import auth as auth_mod

    old, new = MagicMock(name="old"), MagicMock(name="new")
    with (
        patch.object(auth_mod, "get_jwks", new_callable=AsyncMock, side_effect=[old, new]) as m,
        patch.object(auth_mod, "jwks_missing_token_kid", return_value=True),
    ):
        result = await auth_mod._jwks_for_token(MagicMock(), "tok")
    assert result is new
    assert m.await_count == 2


async def test_jwks_for_token_no_refetch_when_kid_present():
    from waggle.api import auth as auth_mod

    old = MagicMock(name="old")
    with (
        patch.object(auth_mod, "get_jwks", new_callable=AsyncMock, side_effect=[old]) as m,
        patch.object(auth_mod, "jwks_missing_token_kid", return_value=False),
    ):
        result = await auth_mod._jwks_for_token(MagicMock(), "tok")
    assert result is old
    assert m.await_count == 1


async def test_jwks_for_token_keeps_original_when_refetch_returns_none():
    from waggle.api import auth as auth_mod

    old = MagicMock(name="old")
    with (
        patch.object(auth_mod, "get_jwks", new_callable=AsyncMock, side_effect=[old, None]) as m,
        patch.object(auth_mod, "jwks_missing_token_kid", return_value=True),
    ):
        result = await auth_mod._jwks_for_token(MagicMock(), "tok")
    assert result is old
    assert m.await_count == 2


async def test_jwks_for_token_returns_none_when_jwks_unavailable():
    from waggle.api import auth as auth_mod

    with (
        patch.object(auth_mod, "get_jwks", new_callable=AsyncMock, side_effect=[None]) as m,
        patch.object(auth_mod, "jwks_missing_token_kid", return_value=True) as miss,
    ):
        result = await auth_mod._jwks_for_token(MagicMock(), "tok")
    assert result is None
    assert m.await_count == 1
    miss.assert_not_called()
