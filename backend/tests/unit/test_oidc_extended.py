"""Extended unit tests for waggle.integrations.oidc.

Covers everything in oidc.py beyond validate_id_token:
- AsyncTTLCache (fresh / stale / set / lock)
- HTTP client lifecycle (get/close)
- require_https (positive + negative)
- _get_discovery_url precedence
- get_oidc_metadata: not configured / cache hit / fresh fetch / non-HTTPS / lock retry
- get_jwks: cache hit / fresh fetch / no metadata / no jwks_uri / non-HTTPS /
            stale fallback on HTTP error
- get_oauth: not configured / register-once
- validate_id_token: signature failure path
"""

from __future__ import annotations

import asyncio
import time
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest

from waggle import integrations
from waggle.integrations import oidc as oidc_mod


@pytest.fixture(autouse=True)
def _reset_oidc_module_state():
    """Reset OAuth singleton + TTL caches between tests in this file."""
    oidc_mod._oauth = None
    oidc_mod._oidc_cache = oidc_mod.AsyncTTLCache(ttl=3600)
    oidc_mod._jwks_cache = oidc_mod.AsyncTTLCache(ttl=3600)
    yield
    oidc_mod._oauth = None
    oidc_mod._oidc_cache = oidc_mod.AsyncTTLCache(ttl=3600)
    oidc_mod._jwks_cache = oidc_mod.AsyncTTLCache(ttl=3600)


# ---------------------------------------------------------------------------
# AsyncTTLCache
# ---------------------------------------------------------------------------


def test_cache_returns_none_when_unset() -> None:
    c = oidc_mod.AsyncTTLCache[int](ttl=10)
    assert c.get_if_fresh() is None
    assert c.get_stale() is None


def test_cache_set_then_get_if_fresh() -> None:
    c = oidc_mod.AsyncTTLCache[str](ttl=10)
    c.set("hello")
    assert c.get_if_fresh() == "hello"
    assert c.get_stale() == "hello"


def test_cache_seconds_since_set_inf_when_unset() -> None:
    c = oidc_mod.AsyncTTLCache[int](ttl=10)
    assert c.seconds_since_set() == float("inf")


def test_cache_seconds_since_set_after_set() -> None:
    c = oidc_mod.AsyncTTLCache[str](ttl=10)
    c.set("v")
    assert 0 <= c.seconds_since_set() < 5


def test_cache_returns_none_after_ttl_expires() -> None:
    c = oidc_mod.AsyncTTLCache[str](ttl=0.05)
    c.set("x")
    time.sleep(0.1)
    assert c.get_if_fresh() is None
    # But the stale value is still available.
    assert c.get_stale() == "x"


def test_cache_lock_property_is_an_asyncio_lock() -> None:
    c = oidc_mod.AsyncTTLCache[int](ttl=10)
    assert isinstance(c.lock, asyncio.Lock)


# ---------------------------------------------------------------------------
# HTTP client lifecycle
# ---------------------------------------------------------------------------


async def test_get_http_client_creates_and_reuses() -> None:
    # Reset shared client first.
    oidc_mod._http_client = None
    c1 = oidc_mod.get_http_client()
    c2 = oidc_mod.get_http_client()
    assert c1 is c2  # reused
    await oidc_mod.close_http_client()
    assert oidc_mod._http_client is None


async def test_get_http_client_recreates_when_closed() -> None:
    oidc_mod._http_client = None
    c1 = oidc_mod.get_http_client()
    await c1.aclose()
    c2 = oidc_mod.get_http_client()
    assert c2 is not c1
    await oidc_mod.close_http_client()


async def test_close_http_client_is_safe_when_unset() -> None:
    oidc_mod._http_client = None
    await oidc_mod.close_http_client()  # no error


async def test_close_http_client_is_safe_when_already_closed() -> None:
    oidc_mod._http_client = None
    c = oidc_mod.get_http_client()
    await c.aclose()
    # Closing again must not blow up.
    await oidc_mod.close_http_client()


# ---------------------------------------------------------------------------
# require_https
# ---------------------------------------------------------------------------


def test_require_https_accepts_https() -> None:
    assert oidc_mod.require_https("https://kc.example.com/realm", "discovery") is True


def test_require_https_accepts_http_in_non_production() -> None:
    """compose.dev.yaml runs Keycloak without TLS, so HTTP is allowed there."""
    from waggle.config import get_settings

    get_settings.cache_clear()
    try:
        assert oidc_mod.require_https("http://kc.example.com/realm", "discovery") is True
    finally:
        get_settings.cache_clear()


def test_require_https_rejects_http_in_production(monkeypatch) -> None:
    from waggle.config import get_settings

    monkeypatch.setenv("WAGGLE_ENVIRONMENT", "production")
    get_settings.cache_clear()
    try:
        assert oidc_mod.require_https("http://kc.example.com/realm", "discovery") is False
    finally:
        monkeypatch.setenv("WAGGLE_ENVIRONMENT", "test")
        get_settings.cache_clear()


def test_require_https_rejects_other_schemes(monkeypatch) -> None:
    """Even in non-production, schemes other than http/https are rejected."""
    monkeypatch.setenv("WAGGLE_ENVIRONMENT", "production")
    from waggle.config import get_settings

    get_settings.cache_clear()
    try:
        assert oidc_mod.require_https("file:///etc/passwd", "discovery") is False
        assert oidc_mod.require_https("javascript:alert(1)", "label") is False
    finally:
        monkeypatch.setenv("WAGGLE_ENVIRONMENT", "test")
        get_settings.cache_clear()


# ---------------------------------------------------------------------------
# _get_discovery_url
# ---------------------------------------------------------------------------


def _settings_with(*, discovery: str = "", issuer: str = "") -> MagicMock:
    s = MagicMock()
    s.oidc_discovery_url = discovery
    s.oidc_issuer = issuer
    return s


def test_discovery_url_prefers_explicit_override() -> None:
    s = _settings_with(
        discovery="https://kc.example.com/realms/waggle/.well-known/openid-configuration",
        issuer="https://other.example.com/realms/x",
    )
    assert oidc_mod._get_discovery_url(s).startswith("https://kc.example.com")


def test_discovery_url_falls_back_to_issuer() -> None:
    s = _settings_with(issuer="https://kc.example.com/realms/waggle")
    url = oidc_mod._get_discovery_url(s)
    assert url == "https://kc.example.com/realms/waggle/.well-known/openid-configuration"


def test_discovery_url_strips_trailing_slash_on_issuer() -> None:
    s = _settings_with(issuer="https://kc.example.com/realms/waggle/")
    url = oidc_mod._get_discovery_url(s)
    assert url == "https://kc.example.com/realms/waggle/.well-known/openid-configuration"


# ---------------------------------------------------------------------------
# get_oidc_metadata
# ---------------------------------------------------------------------------


async def test_get_oidc_metadata_returns_none_when_issuer_unset() -> None:
    s = _settings_with(issuer="")
    assert await oidc_mod.get_oidc_metadata(s) is None


async def test_get_oidc_metadata_returns_cached_when_fresh() -> None:
    s = _settings_with(issuer="https://kc.example.com/realms/waggle")
    oidc_mod._oidc_cache.set({"issuer": "cached-only"})
    result = await oidc_mod.get_oidc_metadata(s)
    assert result == {"issuer": "cached-only"}


async def test_get_oidc_metadata_rejects_non_https_discovery_in_production(
    monkeypatch,
) -> None:
    """compose.dev.yaml allows HTTP discovery; production must still reject it."""
    from waggle.config import get_settings

    monkeypatch.setenv("WAGGLE_ENVIRONMENT", "production")
    get_settings.cache_clear()
    try:
        s = _settings_with(discovery="http://kc.example.com/.well-known/openid-configuration")
        s.oidc_issuer = "http://kc.example.com/realms/waggle"
        result = await oidc_mod.get_oidc_metadata(s)
        assert result is None
    finally:
        monkeypatch.setenv("WAGGLE_ENVIRONMENT", "test")
        get_settings.cache_clear()


async def test_get_oidc_metadata_fetches_when_cache_empty() -> None:
    s = _settings_with(issuer="https://kc.example.com/realms/waggle")
    fake_metadata = {"issuer": "https://kc.example.com/realms/waggle", "token_endpoint": "x"}

    fake_resp = MagicMock()
    fake_resp.json.return_value = fake_metadata
    fake_resp.raise_for_status = MagicMock()

    fake_client = MagicMock()
    fake_client.get = AsyncMock(return_value=fake_resp)

    with patch.object(oidc_mod, "get_http_client", return_value=fake_client):
        result = await oidc_mod.get_oidc_metadata(s)

    assert result == fake_metadata
    # Now cached for the next call.
    assert oidc_mod._oidc_cache.get_if_fresh() == fake_metadata


async def test_get_oidc_metadata_double_check_inside_lock() -> None:
    """Second coroutine that grabs the lock after the first populated should
    return the cached value without performing another HTTP fetch."""
    s = _settings_with(issuer="https://kc.example.com/realms/waggle")

    # Pre-populate inside the lock-protected critical section: simulate by
    # acquiring the lock externally, populating the cache, then calling
    # get_oidc_metadata which will re-enter and find a fresh value.
    fake_client = MagicMock()
    fake_client.get = AsyncMock()  # should never be called

    async with oidc_mod._oidc_cache.lock:
        oidc_mod._oidc_cache.set({"issuer": "primed"})
        # Try to read while still holding the lock (would deadlock on a
        # naive implementation). The double-checked-lock implementation in
        # get_oidc_metadata first checks outside the lock and returns.
        with patch.object(oidc_mod, "get_http_client", return_value=fake_client):
            result = await oidc_mod.get_oidc_metadata(s)

    assert result == {"issuer": "primed"}
    fake_client.get.assert_not_called()


# ---------------------------------------------------------------------------
# get_jwks
# ---------------------------------------------------------------------------


async def test_get_jwks_returns_cached_when_fresh() -> None:
    s = _settings_with(issuer="https://kc.example.com/realms/waggle")
    primed = MagicMock(name="jwks-primed")
    oidc_mod._jwks_cache.set(primed)
    result = await oidc_mod.get_jwks(s)
    assert result is primed


async def test_get_jwks_returns_none_when_no_metadata() -> None:
    s = _settings_with(issuer="")  # not configured
    result = await oidc_mod.get_jwks(s)
    assert result is None


async def test_get_jwks_returns_none_when_jwks_uri_missing() -> None:
    s = _settings_with(issuer="https://kc.example.com/realms/waggle")
    with patch.object(oidc_mod, "get_oidc_metadata", new_callable=AsyncMock) as mock_meta:
        mock_meta.return_value = {"issuer": "https://kc.example.com"}  # no jwks_uri
        result = await oidc_mod.get_jwks(s)
    assert result is None


async def test_get_jwks_rejects_non_https_jwks_uri() -> None:
    s = _settings_with(issuer="https://kc.example.com/realms/waggle")
    with patch.object(oidc_mod, "get_oidc_metadata", new_callable=AsyncMock) as mock_meta:
        mock_meta.return_value = {"jwks_uri": "http://kc.example.com/jwks"}
        result = await oidc_mod.get_jwks(s)
    assert result is None


async def test_get_jwks_falls_back_to_stale_on_http_error() -> None:
    s = _settings_with(issuer="https://kc.example.com/realms/waggle")
    primed_stale = MagicMock(name="stale-jwks")

    # Set a stale value, then expire the TTL.
    oidc_mod._jwks_cache._value = primed_stale
    oidc_mod._jwks_cache._fetched_at = 0  # ancient

    fake_client = MagicMock()
    fake_client.get = AsyncMock(side_effect=httpx.ConnectError("network down"))

    with (
        patch.object(oidc_mod, "get_oidc_metadata", new_callable=AsyncMock) as mock_meta,
        patch.object(oidc_mod, "get_http_client", return_value=fake_client),
    ):
        mock_meta.return_value = {"jwks_uri": "https://kc.example.com/jwks"}
        result = await oidc_mod.get_jwks(s)

    assert result is primed_stale  # graceful degradation


async def test_get_jwks_returns_none_when_no_stale_and_fetch_fails() -> None:
    s = _settings_with(issuer="https://kc.example.com/realms/waggle")
    fake_client = MagicMock()
    fake_client.get = AsyncMock(side_effect=httpx.ConnectError("network down"))

    with (
        patch.object(oidc_mod, "get_oidc_metadata", new_callable=AsyncMock) as mock_meta,
        patch.object(oidc_mod, "get_http_client", return_value=fake_client),
    ):
        mock_meta.return_value = {"jwks_uri": "https://kc.example.com/jwks"}
        result = await oidc_mod.get_jwks(s)

    assert result is None


async def test_get_jwks_double_check_inside_lock() -> None:
    s = _settings_with(issuer="https://kc.example.com/realms/waggle")
    primed = MagicMock(name="primed-jwks")

    fake_client = MagicMock()
    fake_client.get = AsyncMock()

    async with oidc_mod._jwks_cache.lock:
        oidc_mod._jwks_cache.set(primed)
        with (
            patch.object(oidc_mod, "get_oidc_metadata", new_callable=AsyncMock) as mock_meta,
            patch.object(oidc_mod, "get_http_client", return_value=fake_client),
        ):
            mock_meta.return_value = {"jwks_uri": "https://kc.example.com/jwks"}
            result = await oidc_mod.get_jwks(s)

    assert result is primed
    fake_client.get.assert_not_called()


async def test_get_jwks_fresh_fetch_on_empty_cache() -> None:
    s = _settings_with(issuer="https://kc.example.com/realms/waggle")

    # Build a real RSA key pair to give import_key_set something it accepts.
    from authlib.jose import RSAKey
    from cryptography.hazmat.backends import default_backend
    from cryptography.hazmat.primitives.asymmetric import rsa

    private_key = rsa.generate_private_key(
        public_exponent=65537, key_size=2048, backend=default_backend()
    )
    public_jwk = RSAKey.import_key(private_key.public_key())
    keyset_dict = {"keys": [public_jwk.as_dict()]}

    fake_resp = MagicMock()
    fake_resp.json.return_value = keyset_dict
    fake_resp.raise_for_status = MagicMock()

    fake_client = MagicMock()
    fake_client.get = AsyncMock(return_value=fake_resp)

    with (
        patch.object(oidc_mod, "get_oidc_metadata", new_callable=AsyncMock) as mock_meta,
        patch.object(oidc_mod, "get_http_client", return_value=fake_client),
    ):
        mock_meta.return_value = {"jwks_uri": "https://kc.example.com/jwks"}
        result = await oidc_mod.get_jwks(s)

    assert result is not None
    # Cached for next call.
    assert oidc_mod._jwks_cache.get_if_fresh() is result


# ---------------------------------------------------------------------------
# get_oauth
# ---------------------------------------------------------------------------


def test_get_oauth_returns_none_when_client_secret_missing() -> None:
    s = MagicMock()
    secret = MagicMock()
    secret.get_secret_value.return_value = ""
    s.oidc_client_secret = secret
    s.oidc_issuer = "https://kc.example.com/realms/waggle"
    s.oidc_discovery_url = ""
    s.oidc_client_id = "waggle-app"
    assert oidc_mod.get_oauth(s) is None


def test_get_oauth_caches_singleton() -> None:
    s = MagicMock()
    secret = MagicMock()
    secret.get_secret_value.return_value = "shh"
    s.oidc_client_secret = secret
    s.oidc_client_id = "waggle-app"
    s.oidc_issuer = "https://kc.example.com/realms/waggle"
    s.oidc_discovery_url = ""

    oauth1 = oidc_mod.get_oauth(s)
    oauth2 = oidc_mod.get_oauth(s)
    assert oauth1 is not None
    assert oauth1 is oauth2
    assert "keycloak" in oauth1._registry


def test_get_oauth_uses_get_settings_when_none_passed(monkeypatch) -> None:
    """When called without a settings argument, fetch via get_settings()."""
    s = MagicMock()
    secret = MagicMock()
    secret.get_secret_value.return_value = "shh"
    s.oidc_client_secret = secret
    s.oidc_client_id = "waggle-app"
    s.oidc_issuer = "https://kc.example.com/realms/waggle"
    s.oidc_discovery_url = ""

    monkeypatch.setattr("waggle.config.get_settings", lambda: s)
    result = oidc_mod.get_oauth(None)
    assert result is not None


# ---------------------------------------------------------------------------
# validate_id_token: signature/JoseError path
# ---------------------------------------------------------------------------


def test_validate_id_token_returns_none_on_jose_error() -> None:
    """Garbage token -> JoseError raised inside decode -> None returned."""
    s = MagicMock()
    s.oidc_issuer = "https://kc.example.com/realms/waggle"
    s.oidc_client_id = "waggle-app"
    # An empty JWKS (no keys) means decode cannot find a verifying key.
    from authlib.jose import JsonWebKey

    empty_jwks = JsonWebKey.import_key_set({"keys": []})
    result = oidc_mod.validate_id_token("not.a.real.jwt.token", empty_jwks, s)
    assert result is None


# ---------------------------------------------------------------------------
# integrations package re-export
# ---------------------------------------------------------------------------


def test_integrations_package_exports_mattermost_client() -> None:
    """waggle.integrations re-exports MattermostClient as a public symbol."""
    assert hasattr(integrations, "MattermostClient")


# ---------------------------------------------------------------------------
# kid inspection + refetch-on-kid-miss
# ---------------------------------------------------------------------------


def _rsa_jwks_and_token(kid_in_jwks: str | None, kid_in_token: str | None):
    from authlib.jose import JsonWebKey, RSAKey
    from authlib.jose import jwt as _ajwt
    from cryptography.hazmat.primitives.asymmetric import rsa

    pk = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    priv = RSAKey.import_key(pk)
    pub = RSAKey.import_key(pk.public_key()).as_dict()
    if kid_in_jwks is not None:
        pub["kid"] = kid_in_jwks
    jwks = JsonWebKey.import_key_set({"keys": [pub]})
    header = {"alg": "RS256"}
    if kid_in_token is not None:
        header["kid"] = kid_in_token
    tok = _ajwt.encode(header, {"sub": "x"}, priv)
    return jwks, (tok.decode() if isinstance(tok, bytes) else tok)


def test_jwks_missing_token_kid_true_when_absent() -> None:
    jwks, token = _rsa_jwks_and_token("key-A", "key-B")
    assert oidc_mod.jwks_missing_token_kid(jwks, token) is True


def test_jwks_missing_token_kid_false_when_present() -> None:
    jwks, token = _rsa_jwks_and_token("key-A", "key-A")
    assert oidc_mod.jwks_missing_token_kid(jwks, token) is False


def test_jwks_missing_token_kid_false_without_kid() -> None:
    jwks, token = _rsa_jwks_and_token("key-A", None)
    assert oidc_mod.jwks_missing_token_kid(jwks, token) is False


def test_jwks_missing_token_kid_false_on_garbage_token() -> None:
    jwks, _ = _rsa_jwks_and_token("key-A", "key-A")
    assert oidc_mod.jwks_missing_token_kid(jwks, "not-a-jwt") is False


def test_unverified_token_kid_non_dict_header_returns_none() -> None:
    import base64
    import json

    header = base64.urlsafe_b64encode(json.dumps([1, 2]).encode()).rstrip(b"=").decode()
    assert oidc_mod._unverified_token_kid(f"{header}.body.sig") is None


def test_validate_logout_token_unknown_kid_returns_none() -> None:
    """An unknown kid makes authlib raise ValueError; validate must return None."""
    from waggle.integrations.oidc import validate_logout_token

    jwks, token = _rsa_jwks_and_token("key-A", "ghost-key")
    s = MagicMock()
    s.oidc_issuer = "i"
    s.oidc_client_id = "c"
    assert validate_logout_token(token, jwks, s) is None


async def test_get_jwks_force_refresh_throttled_returns_stale() -> None:
    s = _settings_with(issuer="https://kc.example.com/realms/waggle")
    primed = MagicMock(name="just-fetched")
    oidc_mod._jwks_cache.set(primed)  # fetched_at = now -> inside throttle window
    fake_client = MagicMock()
    fake_client.get = AsyncMock()
    with patch.object(oidc_mod, "get_http_client", return_value=fake_client):
        result = await oidc_mod.get_jwks(s, force_refresh=True)
    assert result is primed
    fake_client.get.assert_not_called()


async def test_get_jwks_force_refresh_refetches_when_stale_enough() -> None:
    s = _settings_with(issuer="https://kc.example.com/realms/waggle")
    from authlib.jose import RSAKey
    from cryptography.hazmat.primitives.asymmetric import rsa

    pk = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    keyset_dict = {"keys": [RSAKey.import_key(pk.public_key()).as_dict()]}

    # Old value present but ancient, so the forced-refresh throttle does not apply.
    oidc_mod._jwks_cache._value = MagicMock(name="old")
    oidc_mod._jwks_cache._fetched_at = 0

    fake_resp = MagicMock()
    fake_resp.json.return_value = keyset_dict
    fake_resp.raise_for_status = MagicMock()
    fake_client = MagicMock()
    fake_client.get = AsyncMock(return_value=fake_resp)

    with (
        patch.object(oidc_mod, "get_oidc_metadata", new_callable=AsyncMock) as mock_meta,
        patch.object(oidc_mod, "get_http_client", return_value=fake_client),
    ):
        mock_meta.return_value = {"jwks_uri": "https://kc.example.com/jwks"}
        result = await oidc_mod.get_jwks(s, force_refresh=True)

    fake_client.get.assert_awaited_once()
    assert result is not None
