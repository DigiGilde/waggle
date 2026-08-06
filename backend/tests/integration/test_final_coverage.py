"""Final-mile integration tests for the residual API coverage gaps."""

from __future__ import annotations

import uuid

from httpx import ASGITransport, AsyncClient

from waggle.auth import sign_session
from waggle.config import get_settings
from waggle.crypto import encrypt_token
from waggle.models import ConnectedAccount


async def test_me_oidc_path_returns_dry_run_flag_when_set(
    app_with_session, oidc_user, oidc_session_for_user, monkeypatch
) -> None:
    """OIDC-cookie /me with dry_run=1 includes the flag in the response."""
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
            headers={"Origin": "http://localhost:5173"},
            cookies={"waggle_session": cookie},
        ) as c:
            r = await c.get("/api/auth/me")
        assert r.status_code == 200
        body = r.json()
        assert body["dry_run"] is True
        assert body["user_id"] == str(oidc_user.id)
    finally:
        monkeypatch.setenv("WAGGLE_DRY_RUN", "0")
        get_settings.cache_clear()


async def test_bearer_auth_skips_origin_check(app_with_session, oidc_user) -> None:
    """A POST with Authorization: Bearer skips the Origin check entirely."""
    settings = get_settings()
    cookie = sign_session(
        settings.secret_key.get_secret_value(),
        {"user_id": str(oidc_user.id), "oidc_session_id": str(uuid.uuid4())},
    )
    async with AsyncClient(
        transport=ASGITransport(app=app_with_session),
        base_url="http://testserver",
        headers={
            "Origin": "http://evil.example",
            "Authorization": "Bearer some-extension-token",
        },
        cookies={"waggle_session": cookie},
    ) as c:
        r = await c.post("/api/auth/logout", follow_redirects=False)
    assert r.status_code != 403


async def test_thread_404_when_mm_linked_but_card_missing(
    logged_in_client, session, user_id
) -> None:
    """MM is linked, but the requested card_id does not exist -> 404 from the route."""
    secret = get_settings().secret_key.get_secret_value()
    session.add(
        ConnectedAccount(
            user_id=user_id,
            provider="mattermost",
            base_url="https://chat.example/api/v4",
            token_encrypted=encrypt_token("tok", secret),
            meta={},
            status="ok",
        )
    )
    await session.commit()
    r = await logged_in_client.get(f"/api/mm/thread/{uuid.uuid4()}")
    assert r.status_code == 404
