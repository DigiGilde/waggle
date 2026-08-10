"""Integration tests for the terms-of-service gate.

Tests:
- New user (terms_accepted_at IS NULL) -> GET /api/cards returns 403 problem+json.
- POST /api/me/accept-terms -> 200, terms_accepted_at set.
- After acceptance: GET /api/cards works (200).
"""

from __future__ import annotations

import uuid
from datetime import datetime

from httpx import ASGITransport, AsyncClient

from waggle.auth import sign_session
from waggle.config import get_settings


async def _oidc_cookie(user_id: uuid.UUID, oidc_session_id: uuid.UUID) -> str:
    settings = get_settings()
    return sign_session(
        settings.secret_key.get_secret_value(),
        {"user_id": str(user_id), "oidc_session_id": str(oidc_session_id)},
    )


async def test_cards_returns_403_when_terms_not_accepted(
    app_with_session, session, oidc_user_no_terms, oidc_session_for_user_no_terms
):
    """User without terms -> GET /api/cards returns 403 problem+json."""
    cookie = await _oidc_cookie(oidc_user_no_terms.id, oidc_session_for_user_no_terms.id)

    async with AsyncClient(
        transport=ASGITransport(app=app_with_session),
        base_url="http://testserver",
        headers={"Origin": "http://localhost:5173"},
        cookies={"waggle_session": cookie},
    ) as c:
        r = await c.get("/api/cards")

    assert r.status_code == 403
    body = r.json()
    assert body.get("type") == "/problems/terms-not-accepted"


async def test_accept_terms_sets_accepted_at(
    app_with_session, session, oidc_user_no_terms, oidc_session_for_user_no_terms
):
    """POST /api/me/accept-terms -> 200, returns updated me payload."""
    cookie = await _oidc_cookie(oidc_user_no_terms.id, oidc_session_for_user_no_terms.id)

    async with AsyncClient(
        transport=ASGITransport(app=app_with_session),
        base_url="http://testserver",
        headers={"Origin": "http://localhost:5173"},
        cookies={"waggle_session": cookie},
    ) as c:
        r = await c.post("/api/me/accept-terms", json={"version": 1})

    assert r.status_code == 200
    body = r.json()
    assert body["terms_accepted"] is True
    assert body["user_id"] == str(oidc_user_no_terms.id)
    # The response model drops whatever it does not declare, so pin the whole
    # set: this payload is what the client reuses as its post-acceptance state.
    assert set(body) == {
        "authenticated",
        "user_id",
        "email",
        "terms_accepted",
        "terms_accepted_at",
    }

    # Verify DB was updated and the response echoes its timestamp. Compare
    # instants, not strings: the response serialized the in-memory value, which
    # need not match the stored one character for character.
    await session.refresh(oidc_user_no_terms)
    assert oidc_user_no_terms.terms_accepted_at is not None
    assert oidc_user_no_terms.terms_version == 1
    returned = datetime.fromisoformat(body["terms_accepted_at"])
    stored = oidc_user_no_terms.terms_accepted_at
    assert returned == stored


async def test_cards_works_after_terms_acceptance(
    app_with_session, session, oidc_user_no_terms, oidc_session_for_user_no_terms
):
    """After accepting terms, GET /api/cards returns 200."""
    cookie = await _oidc_cookie(oidc_user_no_terms.id, oidc_session_for_user_no_terms.id)

    async with AsyncClient(
        transport=ASGITransport(app=app_with_session),
        base_url="http://testserver",
        headers={"Origin": "http://localhost:5173"},
        cookies={"waggle_session": cookie},
    ) as c:
        # Accept terms first.
        r = await c.post("/api/me/accept-terms", json={"version": 1})
        assert r.status_code == 200

        # Now cards should work.
        r2 = await c.get("/api/cards")

    assert r2.status_code == 200
    assert "items" in r2.json()
