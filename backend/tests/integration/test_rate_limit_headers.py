"""The rate-limit headers are really sent, on both paths.

`RATE_LIMITED` declares them in the OpenAPI document, but a `responses` entry
is a promise: FastAPI never checks that the response carries what it advertises.
What actually produces them is `headers_enabled=True` on the Limiter, one
keyword in `api/auth.py`, and dropping it would leave the document claiming a
`Retry-After` that no client ever receives.
"""

import contextlib
from datetime import UTC, datetime

from httpx import ASGITransport, AsyncClient

from tests.integration.test_cards_api import _seed_card
from waggle.api import auth as auth_api
from waggle.config import get_settings

RATE_LIMIT_HEADERS = ("X-RateLimit-Limit", "X-RateLimit-Remaining", "X-RateLimit-Reset")


async def test_a_refused_request_says_how_long_to_wait(app_with_session, monkeypatch) -> None:
    """The 429 carries Retry-After in seconds, not the window from the body.

    A client 40 seconds into a one-minute window has 20 seconds left; the
    body's "10 per 1 minute" would have it wait 60.
    """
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
            refused = None
            for _ in range(12):
                r = await c.get("/api/auth/callback", follow_redirects=False)
                if r.status_code == 429:
                    refused = r
                    break

        assert refused is not None, "the callback limit did not fire"
        retry_after = refused.headers.get("Retry-After")
        assert retry_after is not None, dict(refused.headers)
        # Inside the window it is refused in, so at most its length.
        assert 0 <= int(retry_after) <= 60, retry_after
        for header in RATE_LIMIT_HEADERS:
            assert header in refused.headers, dict(refused.headers)
        assert refused.headers["X-RateLimit-Remaining"] == "0"
    finally:
        monkeypatch.setenv("WAGGLE_ENVIRONMENT", "test")
        get_settings.cache_clear()
        with contextlib.suppress(Exception):
            auth_api.limiter.reset()


async def test_a_successful_request_says_how_much_budget_is_left(
    session, user_id, logged_in_client
) -> None:
    """The point of the change: a client can pace itself before being refused.

    slowapi injects these on the success path too, so they ride along on an
    ordinary 200 from a limited route.
    """
    with contextlib.suppress(Exception):
        auth_api.limiter.reset()

    card = await _seed_card(
        session, user_id, source="mattermost", track="inbox", started_at=datetime.now(UTC)
    )
    # Completing the card opens the undo window that cancel-cleanup needs; it
    # answers 410 outside it.
    completed = await logged_in_client.patch(
        f"/api/cards/{card.id}", json={"completed_at": datetime.now(UTC).isoformat()}
    )
    assert completed.status_code == 200
    r = await logged_in_client.post(f"/api/cards/{card.id}/cancel-cleanup")

    assert r.status_code == 200
    for header in RATE_LIMIT_HEADERS:
        assert header in r.headers, dict(r.headers)
    # A budget the caller has not spent yet: fewer than the limit, and not zero.
    limit = int(r.headers["X-RateLimit-Limit"])
    remaining = int(r.headers["X-RateLimit-Remaining"])
    assert 0 < remaining < limit


async def test_an_unlimited_route_carries_no_budget_headers(logged_in_client) -> None:
    """Only limited routes get them, so their presence means something."""
    r = await logged_in_client.get("/api/health")

    assert r.status_code == 200
    for header in (*RATE_LIMIT_HEADERS, "Retry-After"):
        assert header not in r.headers, dict(r.headers)
