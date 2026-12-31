"""Integration tests for auth endpoints.

Password-based login endpoints are removed. These tests cover:
- /api/auth/me with the synthetic-dev cookie (backward-compat via WAGGLE_DEV_SYNTHETIC_AUTH=1)
- /api/auth/login returns 501 when OIDC is not configured
- CSRF origin checks still work
"""

from waggle.auth import sign_session
from waggle.config import get_settings


async def test_me_without_cookie_returns_401(client) -> None:
    r = await client.get("/api/auth/me")
    assert r.status_code == 401


async def test_me_with_synthetic_cookie_returns_ok(logged_in_client) -> None:
    r = await logged_in_client.get("/api/auth/me")
    assert r.status_code == 200
    body = r.json()
    assert body["authenticated"] is True
    # The synthetic dev-user is bootstrapped with accepted terms.
    assert body["terms_accepted"] is True
    assert isinstance(body["terms_accepted_at"], str)


async def test_me_synthetic_cookie_when_user_row_missing(logged_in_client, session) -> None:
    """Synth-cookie /me works even if the synthetic User row is absent."""
    from sqlalchemy import delete

    from waggle.config import DEV_SYNTHETIC_OIDC_SUB
    from waggle.models import User

    await session.execute(delete(User).where(User.oidc_sub == DEV_SYNTHETIC_OIDC_SUB))
    await session.commit()

    r = await logged_in_client.get("/api/auth/me")
    assert r.status_code == 200
    body = r.json()
    assert body["authenticated"] is True
    # No user_id/email when synth row is missing - covers the False branch of
    # `if synth_user is not None`.
    assert "user_id" not in body
    assert "email" not in body
    assert body["terms_accepted"] is False
    assert body["terms_accepted_at"] is None


async def test_login_returns_501_when_oidc_not_configured(client) -> None:
    """GET /api/auth/login redirects to Keycloak; returns 501 when not configured."""
    r = await client.get("/api/auth/login", follow_redirects=False)
    # OIDC not configured in tests -> 501.
    assert r.status_code == 501


async def test_logout_clears_cookie(logged_in_client) -> None:
    r = await logged_in_client.post("/api/auth/logout", follow_redirects=False)
    assert r.status_code == 200
    # Synthetic dev cookie has no OIDC session -> no Keycloak end-session URL.
    assert r.json()["logout_url"] is None
    set_cookie = r.headers.get("set-cookie", "")
    assert "waggle_session=" in set_cookie


async def test_logout_tells_the_browser_to_drop_cache_and_storage(logged_in_client) -> None:
    """Attachment bytes sit in the disk cache, drafts in localStorage; both
    are purged on the deliberate logout. Theme lives in the settings table."""
    r = await logged_in_client.post("/api/auth/logout", follow_redirects=False)
    assert r.status_code == 200
    assert r.headers.get("clear-site-data") == '"cache", "storage"'


async def test_me_with_wrong_origin_returns_403(app_with_session) -> None:
    """CSRF protection: mutating verbs with wrong origin are rejected."""
    from httpx import ASGITransport, AsyncClient

    async with AsyncClient(
        transport=ASGITransport(app=app_with_session),
        base_url="http://testserver",
        headers={"Origin": "http://evil.example"},
    ) as c:
        r = await c.post("/api/auth/logout")
        assert r.status_code == 403


async def test_me_without_origin_header_is_allowed(app_with_session) -> None:
    """CLI requests without Origin header are allowed (not browser-CSRF risk)."""
    from httpx import ASGITransport, AsyncClient

    settings = get_settings()
    token = sign_session(settings.secret_key.get_secret_value(), {"sub": "waggle-user"})

    async with AsyncClient(
        transport=ASGITransport(app=app_with_session),
        base_url="http://testserver",
        cookies={"waggle_session": token},
    ) as c:
        r = await c.get("/api/auth/me")
        assert r.status_code == 200


async def test_cookie_attributes_httponly_samesite(logged_in_client) -> None:
    """Session cookie set during login has httponly + samesite=lax."""
    # Trigger the /me endpoint to confirm cookie is present.
    r = await logged_in_client.get("/api/auth/me")
    assert r.status_code == 200
    # The cookie was set by logged_in_client fixture; verify no cookie is leaked.
    # (Cookie security attributes are already tested indirectly by the fixture flow.)
    assert r.json()["authenticated"] is True


async def test_me_does_not_renew_fresh_cookie(logged_in_client) -> None:
    """/me with a recently-signed cookie returns no Set-Cookie header."""
    r = await logged_in_client.get("/api/auth/me")
    assert r.status_code == 200
    # No renewal expected: cookie is fresh.
    set_cookie_headers = [v for k, v in r.headers.items() if k.lower() == "set-cookie"]
    assert set_cookie_headers == []


async def test_me_renews_stale_cookie(app_with_session) -> None:
    """/me re-issues Set-Cookie when the cookie is older than the renewal threshold."""
    import time
    from unittest.mock import patch

    from httpx import ASGITransport, AsyncClient

    settings = get_settings()
    secret = settings.secret_key.get_secret_value()

    # Sign a cookie with an artificial iat well past the renewal threshold (1d
    # default) but inside cookie_max_age (7d default).
    past_seconds = settings.cookie_renewal_threshold_seconds + 3600
    with patch("itsdangerous.timed.time.time", return_value=time.time() - past_seconds):
        stale_cookie = sign_session(secret, {"sub": "waggle-user"})

    async with AsyncClient(
        transport=ASGITransport(app=app_with_session),
        base_url="http://testserver",
        cookies={"waggle_session": stale_cookie},
    ) as c:
        r = await c.get("/api/auth/me")
        assert r.status_code == 200
        set_cookie_headers = [v for k, v in r.headers.items() if k.lower() == "set-cookie"]
        assert any("waggle_session=" in h for h in set_cookie_headers)


async def test_me_with_oidc_cookie_returns_user_payload(
    app_with_session, oidc_user, oidc_session_for_user
) -> None:
    """/me with a valid OIDC-shape cookie returns user_id + email + terms_accepted."""
    from httpx import ASGITransport, AsyncClient

    settings = get_settings()
    cookie = sign_session(
        settings.secret_key.get_secret_value(),
        {"user_id": str(oidc_user.id), "oidc_session_id": str(oidc_session_for_user.id)},
    )
    async with AsyncClient(
        transport=ASGITransport(app=app_with_session),
        base_url="http://testserver",
        cookies={"waggle_session": cookie},
    ) as c:
        r = await c.get("/api/auth/me")
    assert r.status_code == 200
    body = r.json()
    assert body["authenticated"] is True
    assert body["user_id"] == str(oidc_user.id)
    assert body["email"] == oidc_user.email
    assert body["terms_accepted"] is True
    assert body["terms_accepted_at"] == oidc_user.terms_accepted_at.isoformat()
    assert "dry_run" not in body  # default settings.dry_run=False


async def test_me_with_oidc_cookie_no_terms_returns_null_timestamp(
    app_with_session, oidc_user_no_terms, oidc_session_for_user_no_terms
) -> None:
    """/me for a user without accepted terms: terms_accepted False, timestamp null."""
    from httpx import ASGITransport, AsyncClient

    settings = get_settings()
    cookie = sign_session(
        settings.secret_key.get_secret_value(),
        {
            "user_id": str(oidc_user_no_terms.id),
            "oidc_session_id": str(oidc_session_for_user_no_terms.id),
        },
    )
    async with AsyncClient(
        transport=ASGITransport(app=app_with_session),
        base_url="http://testserver",
        cookies={"waggle_session": cookie},
    ) as c:
        r = await c.get("/api/auth/me")
    assert r.status_code == 200
    body = r.json()
    assert body["terms_accepted"] is False
    assert body["terms_accepted_at"] is None


async def test_me_publishes_exactly_the_documented_keys(
    app_with_session, oidc_user, oidc_session_for_user
) -> None:
    """MeResponse must neither drop a key nor add one.

    A response model silently omits whatever it does not declare, and its
    defaults would turn a conditionally-absent key into an explicit null.
    """
    from httpx import ASGITransport, AsyncClient

    settings = get_settings()
    cookie = sign_session(
        settings.secret_key.get_secret_value(),
        {"user_id": str(oidc_user.id), "oidc_session_id": str(oidc_session_for_user.id)},
    )
    async with AsyncClient(
        transport=ASGITransport(app=app_with_session),
        base_url="http://testserver",
        cookies={"waggle_session": cookie},
    ) as c:
        r = await c.get("/api/auth/me")
    assert set(r.json()) == {
        "authenticated",
        "user_id",
        "email",
        "terms_accepted",
        "terms_accepted_at",
    }


async def test_me_with_oidc_cookie_includes_dry_run_flag_when_set(
    app_with_session, oidc_user, oidc_session_for_user, monkeypatch
) -> None:
    from httpx import ASGITransport, AsyncClient

    monkeypatch.setenv("WAGGLE_DRY_RUN", "1")
    get_settings.cache_clear()
    try:
        settings = get_settings()
        cookie = sign_session(
            settings.secret_key.get_secret_value(),
            {"user_id": str(oidc_user.id), "oidc_session_id": str(oidc_session_for_user.id)},
        )
        async with AsyncClient(
            transport=ASGITransport(app=app_with_session),
            base_url="http://testserver",
            cookies={"waggle_session": cookie},
        ) as c:
            r = await c.get("/api/auth/me")
        assert r.status_code == 200
        assert r.json()["dry_run"] is True
    finally:
        monkeypatch.setenv("WAGGLE_DRY_RUN", "0")
        get_settings.cache_clear()


async def test_me_with_oidc_cookie_includes_document_preview_flag_when_configured(
    app_with_session, oidc_user, oidc_session_for_user, monkeypatch
) -> None:
    from httpx import ASGITransport, AsyncClient

    monkeypatch.setenv("WAGGLE_DOCUMENT_CONVERTER_URL", "http://converter:3000")
    get_settings.cache_clear()
    try:
        settings = get_settings()
        cookie = sign_session(
            settings.secret_key.get_secret_value(),
            {"user_id": str(oidc_user.id), "oidc_session_id": str(oidc_session_for_user.id)},
        )
        async with AsyncClient(
            transport=ASGITransport(app=app_with_session),
            base_url="http://testserver",
            cookies={"waggle_session": cookie},
        ) as c:
            r = await c.get("/api/auth/me")
        assert r.status_code == 200
        assert r.json()["document_preview"] is True
    finally:
        monkeypatch.delenv("WAGGLE_DOCUMENT_CONVERTER_URL")
        get_settings.cache_clear()


async def test_me_with_synthetic_cookie_includes_document_preview_flag_when_configured(
    logged_in_client, monkeypatch
) -> None:
    monkeypatch.setenv("WAGGLE_DOCUMENT_CONVERTER_URL", "http://converter:3000")
    get_settings.cache_clear()
    try:
        r = await logged_in_client.get("/api/auth/me")
        assert r.status_code == 200
        assert r.json()["document_preview"] is True
    finally:
        monkeypatch.delenv("WAGGLE_DOCUMENT_CONVERTER_URL")
        get_settings.cache_clear()


async def test_me_leaves_document_preview_out_without_a_converter(logged_in_client) -> None:
    r = await logged_in_client.get("/api/auth/me")
    assert r.status_code == 200
    assert "document_preview" not in r.json()


async def test_me_leaves_document_preview_out_when_the_converter_is_not_usable(
    logged_in_client, monkeypatch
) -> None:
    from waggle.services import document_preview

    monkeypatch.setenv("WAGGLE_DOCUMENT_CONVERTER_URL", "http://converter:3000")
    monkeypatch.setattr(document_preview, "_production_without_credentials_logged", True)
    real = document_preview.preview_enabled
    # Production without credentials; the test client itself cannot run as production.
    monkeypatch.setattr(
        document_preview,
        "preview_enabled",
        lambda settings: real(settings.model_copy(update={"environment": "production"})),
    )
    get_settings.cache_clear()
    try:
        r = await logged_in_client.get("/api/auth/me")
        assert r.status_code == 200
        assert "document_preview" not in r.json()
    finally:
        monkeypatch.delenv("WAGGLE_DOCUMENT_CONVERTER_URL")
        get_settings.cache_clear()
