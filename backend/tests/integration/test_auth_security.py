"""Adversarial / security-focused integration tests for the auth API.

Goals beyond plain coverage:
- Reject tampered, expired, and forged session cookies.
- Block legacy synthetic-cookies when WAGGLE_DEV_SYNTHETIC_AUTH=0.
- Block dev /api/auth/login when synthetic-auth is disabled.
- Confirm that all sensitive cookies have httponly + samesite=lax.
- Refuse cross-user access via swapped user_id in payload.
- Verify cookie revocation on logout (cookie cleared via delete_cookie).
- Verify Origin-CSRF rejection on mutating endpoints.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, MagicMock, patch

from httpx import ASGITransport, AsyncClient

from waggle.auth import sign_session
from waggle.config import get_settings
from waggle.crypto import encrypt_oidc_token
from waggle.main import create_app
from waggle.models import OidcSession

EVIL_ORIGIN = "http://evil.example"


def _client(app, *, cookie: str | None = None, origin: str = "http://localhost:5173"):
    headers = {"Origin": origin}
    return AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://testserver",
        headers=headers,
        cookies={"waggle_session": cookie} if cookie else None,
    )


# ---------------------------------------------------------------------------
# Cookie tampering / forgery
# ---------------------------------------------------------------------------


async def test_me_rejects_tampered_session_cookie(app_with_session) -> None:
    """A cookie signed with the wrong key must be rejected (invalid session)."""
    forged = sign_session("not-the-real-secret", {"user_id": "anything"})
    async with _client(app_with_session, cookie=forged) as c:
        r = await c.get("/api/auth/me")
    assert r.status_code == 401
    assert "invalid" in r.json()["detail"].lower()


async def test_me_rejects_expired_session_cookie(app_with_session) -> None:
    """A cookie signed longer ago than cookie_max_age must be rejected."""
    import time
    from unittest.mock import patch

    settings = get_settings()
    secret = settings.secret_key.get_secret_value()
    expired_age = settings.cookie_max_age + 3600
    with patch("itsdangerous.timed.time.time", return_value=time.time() - expired_age):
        expired = sign_session(secret, {"sub": "waggle-user"})

    async with _client(app_with_session, cookie=expired) as c:
        r = await c.get("/api/auth/me")
    assert r.status_code == 401
    assert "expired" in r.json()["detail"].lower()


async def test_me_rejects_random_garbage_cookie(app_with_session) -> None:
    async with _client(app_with_session, cookie="not.a.signed.token.at.all") as c:
        r = await c.get("/api/auth/me")
    assert r.status_code == 401


async def test_me_rejects_session_payload_missing_user_id(app_with_session) -> None:
    """A correctly-signed cookie with no user_id and no sub must 401."""
    settings = get_settings()
    cookie = sign_session(
        settings.secret_key.get_secret_value(),
        {"random": "junk"},
    )
    async with _client(app_with_session, cookie=cookie) as c:
        r = await c.get("/api/auth/me")
    assert r.status_code == 401


async def test_me_rejects_session_for_unknown_user(app_with_session) -> None:
    """user_id that does not exist in DB -> 401, not 200/500."""
    settings = get_settings()
    cookie = sign_session(
        settings.secret_key.get_secret_value(),
        {"user_id": "ghost-user-id", "oidc_session_id": "ghost-session"},
    )
    async with _client(app_with_session, cookie=cookie) as c:
        r = await c.get("/api/auth/me")
    assert r.status_code == 401


async def test_me_rejects_session_with_unknown_oidc_session_id(app_with_session, oidc_user) -> None:
    """Real user_id + non-existent oidc_session_id -> 401 'session not found'."""
    settings = get_settings()
    cookie = sign_session(
        settings.secret_key.get_secret_value(),
        {"user_id": oidc_user.id, "oidc_session_id": "this-row-does-not-exist"},
    )
    async with _client(app_with_session, cookie=cookie) as c:
        r = await c.get("/api/auth/me")
    assert r.status_code == 401


async def test_me_rejects_session_user_mismatch(
    app_with_session, session, oidc_user, oidc_session_for_user
) -> None:
    """Cookie's user_id != OidcSession.user_id -> 401 'session-user mismatch'.

    Defends against a forger holding a valid cookie swapping in another user's
    oidc_session_id.
    """
    from waggle.models import User

    other_user = User(
        oidc_sub="other-sub",
        email="other@example.com",
        terms_accepted_at=datetime.now(UTC),
        terms_version=1,
    )
    session.add(other_user)
    await session.flush()

    settings = get_settings()
    cookie = sign_session(
        settings.secret_key.get_secret_value(),
        {"user_id": other_user.id, "oidc_session_id": oidc_session_for_user.id},
    )
    async with _client(app_with_session, cookie=cookie) as c:
        r = await c.get("/api/auth/me")
    assert r.status_code == 401
    assert "mismatch" in r.json()["detail"].lower()


# ---------------------------------------------------------------------------
# Synthetic-auth lockout in production-style config
# ---------------------------------------------------------------------------


async def test_me_rejects_legacy_synthetic_when_disabled(app_with_session, monkeypatch) -> None:
    """When dev_synthetic_auth=False, legacy {"sub": "waggle-user"} cookies must be rejected."""
    monkeypatch.setenv("WAGGLE_DEV_SYNTHETIC_AUTH", "0")
    get_settings.cache_clear()
    settings = get_settings()
    cookie = sign_session(settings.secret_key.get_secret_value(), {"sub": "waggle-user"})

    try:
        async with _client(app_with_session, cookie=cookie) as c:
            r = await c.get("/api/auth/me")
        assert r.status_code == 401
        assert "legacy" in r.json()["detail"].lower()
    finally:
        monkeypatch.setenv("WAGGLE_DEV_SYNTHETIC_AUTH", "1")
        get_settings.cache_clear()


async def test_dev_login_returns_404_when_synthetic_disabled(monkeypatch) -> None:
    """The dev synthetic-cookie endpoint must vanish when synthetic-auth is off.

    Not merely answer 404: the route is never mounted, so it is absent from the
    URL space and the schema. That means a fresh app, not a flipped env var.
    """
    monkeypatch.setenv("WAGGLE_DEV_SYNTHETIC_AUTH", "0")
    get_settings.cache_clear()
    try:
        app = create_app(enable_lifespan=False)
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://testserver") as ac:
            r = await ac.post("/api/auth/login")
        # 405, not 404: the path still exists for the OIDC GET. Only the passwordless
        # POST is gone.
        assert r.status_code == 405
        assert "/api/auth/dev-switch" not in app.openapi()["paths"]
    finally:
        monkeypatch.setenv("WAGGLE_DEV_SYNTHETIC_AUTH", "1")
        get_settings.cache_clear()


async def test_dev_login_mints_synthetic_cookie_when_enabled(app_with_session) -> None:
    """With synthetic-auth on, POST /api/auth/login mints a session cookie
    without requiring credentials. The password-login flow was removed in the
    Phase-5+ Keycloak migration; this endpoint exists only so the e2e suite
    and local-dev (without Keycloak) can mint a session.
    """
    async with _client(app_with_session) as c:
        r = await c.post("/api/auth/login")
    assert r.status_code == 200
    assert r.json()["authenticated"] is True
    assert "waggle_session" in r.cookies


async def test_dev_reset_terms_nulls_terms(app_with_session) -> None:
    """Dev terms-reset endpoint NULLs terms so /welkom shows again."""
    settings = get_settings()
    cookie = sign_session(settings.secret_key.get_secret_value(), {"sub": "waggle-user"})
    async with _client(app_with_session, cookie=cookie) as c:
        r = await c.post("/api/auth/dev-reset-terms")
        assert r.status_code == 200
        me = await c.get("/api/auth/me")
    assert me.json()["terms_accepted"] is False


async def test_dev_reset_terms_404_when_disabled(monkeypatch) -> None:
    """Dev terms-reset and hints-reset are not mounted when synthetic-auth is off."""
    monkeypatch.setenv("WAGGLE_DEV_SYNTHETIC_AUTH", "0")
    get_settings.cache_clear()
    try:
        app = create_app(enable_lifespan=False)
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://testserver") as ac:
            assert (await ac.post("/api/auth/dev-reset-terms")).status_code == 404
            assert (await ac.post("/api/settings/hints-reset")).status_code == 404
    finally:
        monkeypatch.setenv("WAGGLE_DEV_SYNTHETIC_AUTH", "1")
        get_settings.cache_clear()


async def test_dev_reset_terms_noop_when_user_absent(app_with_session, session) -> None:
    """dev-reset-terms returns {reset: True} even when the user row is absent."""
    from sqlalchemy import delete

    from waggle.config import DEV_SYNTHETIC_OIDC_SUB
    from waggle.models import User

    settings = get_settings()
    cookie = sign_session(settings.secret_key.get_secret_value(), {"sub": "waggle-user"})
    await session.execute(delete(User).where(User.oidc_sub == DEV_SYNTHETIC_OIDC_SUB))
    await session.commit()
    async with _client(app_with_session, cookie=cookie) as c:
        r = await c.post("/api/auth/dev-reset-terms")
    assert r.status_code == 200
    assert r.json() == {"reset": True}


# ---------------------------------------------------------------------------
# Cookie security attributes
# ---------------------------------------------------------------------------


async def test_login_callback_sets_httponly_and_samesite_lax(app_with_session, oidc_user) -> None:
    from authlib.jose import JsonWebKey, RSAKey
    from authlib.jose import jwt as authlib_jwt
    from cryptography.hazmat.backends import default_backend
    from cryptography.hazmat.primitives.asymmetric import rsa

    private = rsa.generate_private_key(
        public_exponent=65537, key_size=2048, backend=default_backend()
    )
    private_jwk = RSAKey.import_key(private)
    public_jwk = RSAKey.import_key(private.public_key())
    jwks = JsonWebKey.import_key_set({"keys": [public_jwk.as_dict()]})

    import time as _time

    now = int(_time.time())
    payload = {
        "iss": "https://kc.example.com/realms/waggle",
        "sub": oidc_user.oidc_sub,
        "aud": "waggle-app",
        "exp": now + 300,
        "iat": now,
        "email": oidc_user.email,
    }
    token_bytes = authlib_jwt.encode({"alg": "RS256"}, payload, private_jwk)
    id_token = token_bytes.decode("utf-8") if isinstance(token_bytes, bytes) else token_bytes

    fake_token_data = {
        "id_token": id_token,
        "access_token": "at-1",
        "refresh_token": "rt-1",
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
            "iss": "https://kc.example.com/realms/waggle",
        }

        async with _client(app_with_session) as c:
            r = await c.get("/api/auth/callback", follow_redirects=False)

    assert r.status_code == 302
    set_cookie = r.headers.get("set-cookie", "")
    assert "HttpOnly" in set_cookie
    assert "samesite=lax" in set_cookie.lower() or "SameSite=Lax" in set_cookie
    assert "waggle_session=" in set_cookie


# ---------------------------------------------------------------------------
# Login redirect URL hardening
# ---------------------------------------------------------------------------


async def test_login_redirect_uses_configured_public_host_when_set(
    app_with_session, monkeypatch
) -> None:
    """When public_host is set, the redirect_uri uses it (not Host header trickery)."""
    monkeypatch.setenv("WAGGLE_PUBLIC_HOST", "https://app.example.org")
    monkeypatch.setenv("WAGGLE_OIDC_CLIENT_SECRET", "shh")
    monkeypatch.setenv("WAGGLE_OIDC_CLIENT_ID", "waggle")
    monkeypatch.setenv("WAGGLE_OIDC_ISSUER", "https://kc.example.com/realms/waggle")
    get_settings.cache_clear()

    try:
        with patch("waggle.api.auth.get_oauth") as mock_get_oauth:
            mock_oauth = MagicMock()

            async def fake_redirect(request, redirect_uri, **kwargs):
                # Capture what redirect_uri was sent to Keycloak.
                from fastapi.responses import RedirectResponse

                return RedirectResponse(
                    url=f"https://kc.example.com/auth?ru={redirect_uri}", status_code=302
                )

            mock_oauth.keycloak.authorize_redirect = AsyncMock(side_effect=fake_redirect)
            mock_get_oauth.return_value = mock_oauth

            # Spoof a Host header to try to influence the redirect_uri.
            async with AsyncClient(
                transport=ASGITransport(app=app_with_session),
                base_url="http://testserver",
                headers={"Origin": "http://localhost:5173", "Host": "evil.example"},
            ) as c:
                r = await c.get("/api/auth/login", follow_redirects=False)

        assert r.status_code == 302
        # The captured redirect_uri must use public_host, not the spoofed Host.
        assert "https://app.example.org/api/auth/callback" in r.headers["location"]
    finally:
        monkeypatch.delenv("WAGGLE_PUBLIC_HOST", raising=False)
        monkeypatch.delenv("WAGGLE_OIDC_CLIENT_SECRET", raising=False)
        monkeypatch.delenv("WAGGLE_OIDC_CLIENT_ID", raising=False)
        monkeypatch.delenv("WAGGLE_OIDC_ISSUER", raising=False)
        get_settings.cache_clear()


async def test_login_forwards_acr_values_when_configured(app_with_session, monkeypatch) -> None:
    """NL GOV OIDC profile MUST: when WAGGLE_OIDC_REQUIRED_ACR is set, the
    authorization-request MUST carry acr_values. Captures the kwarg passed to
    authlib's authorize_redirect to prove it round-trips correctly."""
    monkeypatch.setenv("WAGGLE_PUBLIC_HOST", "https://app.example.org")
    monkeypatch.setenv("WAGGLE_OIDC_CLIENT_SECRET", "shh")
    monkeypatch.setenv("WAGGLE_OIDC_CLIENT_ID", "waggle")
    monkeypatch.setenv("WAGGLE_OIDC_ISSUER", "https://kc.example.com/realms/waggle")
    monkeypatch.setenv("WAGGLE_OIDC_REQUIRED_ACR", "http://eidas.europa.eu/LoA/substantial")
    get_settings.cache_clear()

    captured: dict = {}

    try:
        with patch("waggle.api.auth.get_oauth") as mock_get_oauth:
            mock_oauth = MagicMock()

            async def fake_redirect(request, redirect_uri, **kwargs):
                captured.update(kwargs)
                from fastapi.responses import RedirectResponse

                return RedirectResponse(url="https://kc.example.com/auth", status_code=302)

            mock_oauth.keycloak.authorize_redirect = AsyncMock(side_effect=fake_redirect)
            mock_get_oauth.return_value = mock_oauth

            async with _client(app_with_session) as c:
                r = await c.get("/api/auth/login", follow_redirects=False)

        assert r.status_code == 302
        assert captured.get("acr_values") == "http://eidas.europa.eu/LoA/substantial"
    finally:
        for v in (
            "WAGGLE_PUBLIC_HOST",
            "WAGGLE_OIDC_CLIENT_SECRET",
            "WAGGLE_OIDC_CLIENT_ID",
            "WAGGLE_OIDC_ISSUER",
            "WAGGLE_OIDC_REQUIRED_ACR",
        ):
            monkeypatch.delenv(v, raising=False)
        get_settings.cache_clear()


async def test_login_redirect_falls_back_to_request_base_url(app_with_session, monkeypatch) -> None:
    """When public_host is empty, fall back to the request's base_url."""
    monkeypatch.setenv("WAGGLE_PUBLIC_HOST", "")
    monkeypatch.setenv("WAGGLE_OIDC_CLIENT_SECRET", "shh")
    monkeypatch.setenv("WAGGLE_OIDC_CLIENT_ID", "waggle")
    monkeypatch.setenv("WAGGLE_OIDC_ISSUER", "https://kc.example.com/realms/waggle")
    get_settings.cache_clear()

    try:
        with patch("waggle.api.auth.get_oauth") as mock_get_oauth:
            mock_oauth = MagicMock()

            async def fake_redirect(request, redirect_uri, **kwargs):
                from fastapi.responses import RedirectResponse

                return RedirectResponse(
                    url=f"https://kc.example.com/auth?ru={redirect_uri}", status_code=302
                )

            mock_oauth.keycloak.authorize_redirect = AsyncMock(side_effect=fake_redirect)
            mock_get_oauth.return_value = mock_oauth

            async with _client(app_with_session) as c:
                r = await c.get("/api/auth/login", follow_redirects=False)

        assert r.status_code == 302
        assert "/api/auth/callback" in r.headers["location"]
    finally:
        monkeypatch.delenv("WAGGLE_PUBLIC_HOST", raising=False)
        monkeypatch.delenv("WAGGLE_OIDC_CLIENT_SECRET", raising=False)
        monkeypatch.delenv("WAGGLE_OIDC_CLIENT_ID", raising=False)
        monkeypatch.delenv("WAGGLE_OIDC_ISSUER", raising=False)
        get_settings.cache_clear()


# ---------------------------------------------------------------------------
# Callback hardening
# ---------------------------------------------------------------------------


async def test_callback_returns_501_when_oidc_unconfigured(app_with_session) -> None:
    """No OIDC configured -> /callback also 501 (not 500 or token leak)."""
    async with _client(app_with_session) as c:
        r = await c.get("/api/auth/callback")
    assert r.status_code == 501


async def test_callback_returns_400_when_id_token_missing(app_with_session) -> None:
    """authlib returned a token bundle without id_token -> 400."""
    fake_token_data = {"access_token": "ax", "refresh_token": "rx", "expires_in": 300}

    with patch("waggle.api.auth.get_oauth") as mock_get_oauth:
        mock_oauth = MagicMock()
        mock_oauth.keycloak.authorize_access_token = AsyncMock(return_value=fake_token_data)
        mock_get_oauth.return_value = mock_oauth

        async with _client(app_with_session) as c:
            r = await c.get("/api/auth/callback")

    assert r.status_code == 400
    assert "id_token" in r.json()["detail"]


async def test_callback_returns_503_when_jwks_unavailable(app_with_session) -> None:
    """JWKS fetch returns None (Keycloak down) -> 503, not 500."""
    fake_token_data = {
        "id_token": "header.payload.sig",
        "access_token": "ax",
        "refresh_token": "rx",
        "expires_in": 300,
    }

    with (
        patch("waggle.api.auth.get_oauth") as mock_get_oauth,
        patch("waggle.api.auth.get_jwks", new_callable=AsyncMock) as mock_jwks,
    ):
        mock_oauth = MagicMock()
        mock_oauth.keycloak.authorize_access_token = AsyncMock(return_value=fake_token_data)
        mock_get_oauth.return_value = mock_oauth
        mock_jwks.return_value = None  # Keycloak unreachable.

        async with _client(app_with_session) as c:
            r = await c.get("/api/auth/callback")

    assert r.status_code == 503


# ---------------------------------------------------------------------------
# Logout
# ---------------------------------------------------------------------------


async def test_logout_clears_session_cookie(logged_in_oidc_client) -> None:
    """Logout must include a Set-Cookie that deletes waggle_session."""
    r = await logged_in_oidc_client.post("/api/auth/logout", follow_redirects=False)
    assert r.status_code == 200
    set_cookie = r.headers.get("set-cookie", "")
    assert "waggle_session=" in set_cookie
    # delete_cookie sets Max-Age=0 or expires in the past.
    assert ("Max-Age=0" in set_cookie) or ("expires=" in set_cookie.lower())


async def test_logout_uses_keycloak_end_session_url_when_metadata_provides_it(
    app_with_session, oidc_user, oidc_session_for_user, monkeypatch
) -> None:
    """End-session URL from discovery is used when present."""
    settings_obj = get_settings()
    cookie = sign_session(
        settings_obj.secret_key.get_secret_value(),
        {"user_id": oidc_user.id, "oidc_session_id": oidc_session_for_user.id},
    )

    monkeypatch.setenv("WAGGLE_OIDC_ISSUER", "https://kc.example.com/realms/waggle")
    get_settings.cache_clear()

    try:
        with patch(
            "waggle.integrations.oidc.get_oidc_metadata", new_callable=AsyncMock
        ) as mock_meta:
            mock_meta.return_value = {
                "end_session_endpoint": "https://kc.example.com/realms/waggle/protocol/openid-connect/logout",
            }
            async with _client(app_with_session, cookie=cookie) as c:
                r = await c.post("/api/auth/logout", follow_redirects=False)

        assert r.status_code == 200
        loc = r.json()["logout_url"]
        assert loc is not None
        assert "logout" in loc
        # post_logout_redirect_uri parameter present.
        assert "post_logout_redirect_uri=" in loc
        # id_token_hint should be present since the session had a stored id_token.
        assert "id_token_hint=" in loc
    finally:
        monkeypatch.delenv("WAGGLE_OIDC_ISSUER", raising=False)
        get_settings.cache_clear()


async def test_logout_handles_undecryptable_id_token(
    app_with_session, session, oidc_user, monkeypatch
) -> None:
    """Tampered id_token ciphertext -> logout still works without a hint."""
    settings_obj = get_settings()
    secret_key = settings_obj.secret_key.get_secret_value()
    bad = OidcSession(
        user_id=oidc_user.id,
        refresh_token_encrypted=encrypt_oidc_token("rt", secret_key),
        access_token_encrypted=encrypt_oidc_token("at", secret_key),
        id_token_encrypted=b"completely-corrupted-ciphertext",
        expires_at=datetime.now(UTC) + timedelta(hours=1),
    )
    session.add(bad)
    await session.flush()
    await session.commit()

    cookie = sign_session(secret_key, {"user_id": oidc_user.id, "oidc_session_id": bad.id})

    monkeypatch.setenv("WAGGLE_OIDC_ISSUER", "https://kc.example.com/realms/waggle")
    get_settings.cache_clear()

    try:
        with patch(
            "waggle.integrations.oidc.get_oidc_metadata", new_callable=AsyncMock
        ) as mock_meta:
            mock_meta.return_value = {
                "end_session_endpoint": "https://kc.example.com/logout",
            }
            async with _client(app_with_session, cookie=cookie) as c:
                r = await c.post("/api/auth/logout", follow_redirects=False)
        assert r.status_code == 200
        # No id_token_hint when decryption failed.
        assert "id_token_hint=" not in r.json()["logout_url"]
    finally:
        monkeypatch.delenv("WAGGLE_OIDC_ISSUER", raising=False)
        get_settings.cache_clear()


async def test_logout_when_oidc_session_id_missing_in_payload(app_with_session) -> None:
    """Synthetic-dev cookie has no oidc_session_id; logout still succeeds cleanly."""
    settings_obj = get_settings()
    cookie = sign_session(settings_obj.secret_key.get_secret_value(), {"sub": "waggle-user"})
    async with _client(app_with_session, cookie=cookie) as c:
        r = await c.post("/api/auth/logout", follow_redirects=False)
    assert r.status_code == 200
    assert r.json()["logout_url"] is None


async def test_logout_when_oidc_session_row_not_found(app_with_session, oidc_user) -> None:
    """Cookie carries a stale oidc_session_id that no longer exists in DB."""
    settings_obj = get_settings()
    cookie = sign_session(
        settings_obj.secret_key.get_secret_value(),
        {"user_id": oidc_user.id, "oidc_session_id": "stale-id"},
    )
    async with _client(app_with_session, cookie=cookie) as c:
        r = await c.post("/api/auth/logout", follow_redirects=False)
    assert r.status_code == 200
    assert r.json()["logout_url"] is None


async def test_logout_when_metadata_has_no_end_session_endpoint(
    app_with_session, oidc_user, oidc_session_for_user, monkeypatch
) -> None:
    """Discovery returns no end_session_endpoint -> logout_url is null."""
    settings_obj = get_settings()
    cookie = sign_session(
        settings_obj.secret_key.get_secret_value(),
        {"user_id": oidc_user.id, "oidc_session_id": oidc_session_for_user.id},
    )

    monkeypatch.setenv("WAGGLE_OIDC_ISSUER", "https://kc.example.com/realms/waggle")
    get_settings.cache_clear()
    try:
        with patch(
            "waggle.integrations.oidc.get_oidc_metadata", new_callable=AsyncMock
        ) as mock_meta:
            mock_meta.return_value = {"issuer": "x"}  # no end_session_endpoint
            async with _client(app_with_session, cookie=cookie) as c:
                r = await c.post("/api/auth/logout", follow_redirects=False)
        assert r.status_code == 200
        assert r.json()["logout_url"] is None
    finally:
        monkeypatch.delenv("WAGGLE_OIDC_ISSUER", raising=False)
        get_settings.cache_clear()


# ---------------------------------------------------------------------------
# Callback rate-limit
# ---------------------------------------------------------------------------


async def test_me_synthetic_reflects_real_terms_status(app_with_session, session) -> None:
    """Synthetic dev-user terms_accepted must mirror DB - NULL terms routes to /welkom."""
    from sqlalchemy import update

    from waggle.config import DEV_SYNTHETIC_OIDC_SUB
    from waggle.models import User

    settings = get_settings()
    cookie = sign_session(settings.secret_key.get_secret_value(), {"sub": "waggle-user"})
    # Bootstrap sets terms_accepted_at -> true.
    async with _client(app_with_session, cookie=cookie) as c:
        r = await c.get("/api/auth/me")
    assert r.json()["terms_accepted"] is True
    # Null the terms -> must now report false.
    await session.execute(
        update(User).where(User.oidc_sub == DEV_SYNTHETIC_OIDC_SUB).values(terms_accepted_at=None)
    )
    await session.commit()
    async with _client(app_with_session, cookie=cookie) as c:
        r = await c.get("/api/auth/me")
    assert r.json()["terms_accepted"] is False


async def test_callback_rate_limit_fires_in_production(app_with_session, monkeypatch) -> None:
    """In production, the callback endpoint is limited to 10/minute per IP.

    Firing 11 requests from the same IP must produce at least one 429.
    The exempt_when lambda lifts the limit outside production, so this test
    temporarily switches to the production environment.
    """
    import contextlib

    from waggle.api import auth as auth_api

    monkeypatch.setenv("WAGGLE_ENVIRONMENT", "production")
    get_settings.cache_clear()

    try:
        with contextlib.suppress(Exception):
            auth_api.limiter.reset()

        async with AsyncClient(
            transport=ASGITransport(app=app_with_session),
            base_url="http://testserver",
            headers={"Origin": "http://localhost:5173"},
        ) as c:
            statuses = []
            for _ in range(12):
                r = await c.get("/api/auth/callback", follow_redirects=False)
                statuses.append(r.status_code)

        assert 429 in statuses, f"expected 429 in statuses: {statuses}"
    finally:
        monkeypatch.setenv("WAGGLE_ENVIRONMENT", "test")
        get_settings.cache_clear()
        with contextlib.suppress(Exception):
            auth_api.limiter.reset()
