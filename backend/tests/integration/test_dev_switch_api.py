"""Integration tests for POST /api/auth/dev-switch (build-gated dev tool)."""

from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select

from waggle.config import get_settings
from waggle.main import create_app
from waggle.models import User

_ORIGIN = {"Origin": "http://testserver"}


async def test_dev_switch_creates_persona_and_resolves(logged_in_client, session) -> None:
    r = await logged_in_client.post("/api/auth/dev-switch", json={"user": "noor"}, headers=_ORIGIN)
    assert r.status_code == 200
    assert r.json() == {"user": "noor"}

    # Cookie switched: /me now resolves the (lazily created) noor persona.
    me = await logged_in_client.get("/api/auth/me")
    assert me.status_code == 200
    assert me.json()["email"] == "noor@waggle.local"

    # deps.require_user resolves the switched user too: a fresh persona has
    # no connected servers.
    accounts = await logged_in_client.get("/api/accounts")
    assert accounts.status_code == 200
    assert accounts.json()["accounts"] == []

    count = (
        await session.execute(
            select(func.count()).select_from(User).where(User.oidc_sub == "dev-synthetic-noor")
        )
    ).scalar_one()
    assert count == 1


async def test_dev_switch_existing_persona_not_duplicated(logged_in_client, session) -> None:
    r1 = await logged_in_client.post("/api/auth/dev-switch", json={"user": "noor"}, headers=_ORIGIN)
    assert r1.status_code == 200
    # Second switch hits the "user already exists" branch (no re-create).
    r2 = await logged_in_client.post("/api/auth/dev-switch", json={"user": "noor"}, headers=_ORIGIN)
    assert r2.status_code == 200

    count = (
        await session.execute(
            select(func.count()).select_from(User).where(User.oidc_sub == "dev-synthetic-noor")
        )
    ).scalar_one()
    assert count == 1


async def test_dev_switch_unknown_user_400(logged_in_client) -> None:
    r = await logged_in_client.post("/api/auth/dev-switch", json={"user": "ghost"}, headers=_ORIGIN)
    assert r.status_code == 400


async def test_dev_switch_404_when_synthetic_auth_off(monkeypatch, session) -> None:
    monkeypatch.setenv("WAGGLE_DEV_SYNTHETIC_AUTH", "0")
    monkeypatch.setenv("WAGGLE_DRY_RUN", "0")
    get_settings.cache_clear()
    try:
        app = create_app(enable_lifespan=False)
        from waggle.api.deps import db_session

        async def _session_override():
            yield session

        app.dependency_overrides[db_session] = _session_override
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://testserver") as ac:
            r = await ac.post("/api/auth/dev-switch", json={"user": "noor"}, headers=_ORIGIN)
        assert r.status_code == 404
    finally:
        get_settings.cache_clear()


async def test_dev_switch_applies_to_me_router(logged_in_client, session) -> None:
    """/api/me/* must resolve the switched persona, not the default dev-user.

    me.py has its own resolver (require_user_problem); when it ignored the switch,
    accepting the terms as "noor" silently wrote them to the default dev-user - so
    noor stayed stuck on /welkom, and DELETE /api/me would have hit the wrong row.
    """

    async def default_terms():
        row = (
            await session.execute(select(User).where(User.oidc_sub == "dev-synthetic"))
        ).scalar_one()
        return row.terms_accepted_at

    before = await default_terms()

    await logged_in_client.post("/api/auth/dev-switch", json={"user": "noor"}, headers=_ORIGIN)

    r = await logged_in_client.post("/api/me/accept-terms", json={"version": 1}, headers=_ORIGIN)
    assert r.status_code == 200
    assert r.json()["email"] == "noor@waggle.local"

    noor = (
        await session.execute(select(User).where(User.oidc_sub == "dev-synthetic-noor"))
    ).scalar_one()
    assert noor.terms_accepted_at is not None

    # The default dev-user must be untouched by noor accepting the terms.
    assert await default_terms() == before
