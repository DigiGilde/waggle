"""Unit tests for build_keycloak_end_session_url helper."""

from unittest.mock import AsyncMock, patch

import pytest
from fastapi import Request

from waggle.api.auth import build_keycloak_end_session_url
from waggle.config import Settings
from waggle.models import OidcSession


def _make_request() -> Request:
    """Construct a minimal ASGI Request usable as a function arg."""
    scope = {
        "type": "http",
        "method": "GET",
        "path": "/api/auth/logout",
        "headers": [(b"host", b"example.test")],
        "scheme": "http",
        "server": ("example.test", 80),
        "root_path": "",
        "query_string": b"",
    }
    return Request(scope)


def _make_oidc_session(id_token_encrypted: bytes = b"x" * 32) -> OidcSession:
    return OidcSession(
        id="00000000-0000-0000-0000-000000000001",
        user_id="00000000-0000-0000-0000-000000000002",
        refresh_token_encrypted=b"r" * 32,
        access_token_encrypted=b"a" * 32,
        id_token_encrypted=id_token_encrypted,
    )


@pytest.mark.asyncio
async def test_returns_none_when_metadata_unavailable() -> None:
    request = _make_request()
    settings = Settings(
        secret_key="x" * 32, password_hash="$2b$12$abc", public_host="https://waggle.test"
    )
    with patch("waggle.integrations.oidc.get_oidc_metadata", new=AsyncMock(return_value=None)):
        result = await build_keycloak_end_session_url(request, settings, _make_oidc_session())
    assert result is None


@pytest.mark.asyncio
async def test_returns_none_when_end_session_endpoint_missing() -> None:
    request = _make_request()
    settings = Settings(
        secret_key="x" * 32, password_hash="$2b$12$abc", public_host="https://waggle.test"
    )
    with patch(
        "waggle.integrations.oidc.get_oidc_metadata",
        new=AsyncMock(return_value={"issuer": "x"}),
    ):
        result = await build_keycloak_end_session_url(request, settings, _make_oidc_session())
    assert result is None


@pytest.mark.asyncio
async def test_extra_params_override_post_logout_redirect_uri() -> None:
    """Caller-supplied extra_params should override the default redirect URI."""
    request = _make_request()
    settings = Settings(
        secret_key="x" * 32, password_hash="$2b$12$abc", public_host="https://waggle.test"
    )
    with (
        patch(
            "waggle.integrations.oidc.get_oidc_metadata",
            new=AsyncMock(return_value={"end_session_endpoint": "https://kc.test/logout"}),
        ),
        patch("waggle.crypto.decrypt_oidc_token", return_value="header.payload.sig"),
    ):
        result = await build_keycloak_end_session_url(
            request,
            settings,
            _make_oidc_session(),
            extra_params={"post_logout_redirect_uri": "https://waggle.test/account-verwijderd"},
        )
    assert result is not None
    assert "post_logout_redirect_uri=https%3A%2F%2Fwaggle.test%2Faccount-verwijderd" in result
    assert "id_token_hint=header.payload.sig" in result


@pytest.mark.asyncio
async def test_empty_decrypted_id_token_skips_id_token_hint() -> None:
    """A decrypt that yields an empty string must not add id_token_hint."""
    request = _make_request()
    settings = Settings(
        secret_key="x" * 32, password_hash="$2b$12$abc", public_host="https://waggle.test"
    )
    with (
        patch(
            "waggle.integrations.oidc.get_oidc_metadata",
            new=AsyncMock(return_value={"end_session_endpoint": "https://kc.test/logout"}),
        ),
        patch("waggle.crypto.decrypt_oidc_token", return_value=""),
    ):
        result = await build_keycloak_end_session_url(request, settings, _make_oidc_session())
    assert result is not None
    assert "id_token_hint" not in result


@pytest.mark.asyncio
async def test_decrypt_failure_degrades_gracefully() -> None:
    """Exceptions from decrypt_oidc_token are swallowed; URL is still built."""
    request = _make_request()
    settings = Settings(
        secret_key="x" * 32, password_hash="$2b$12$abc", public_host="https://waggle.test"
    )
    with (
        patch(
            "waggle.integrations.oidc.get_oidc_metadata",
            new=AsyncMock(return_value={"end_session_endpoint": "https://kc.test/logout"}),
        ),
        patch("waggle.crypto.decrypt_oidc_token", side_effect=RuntimeError("bad key")),
    ):
        result = await build_keycloak_end_session_url(request, settings, _make_oidc_session())
    assert result is not None
    assert "id_token_hint" not in result
