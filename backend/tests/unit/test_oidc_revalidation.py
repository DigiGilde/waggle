"""Pull-based session revalidation against Keycloak."""

import asyncio
import uuid

import httpx
import pytest

from waggle.config import Settings
from waggle.crypto import encrypt_oidc_token
from waggle.models import OidcSession, User
from waggle.services import oidc_revalidation as mod


class FakeClock:
    def __init__(self) -> None:
        self.now = 1000.0

    def monotonic(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


class FakeHttp:
    """Stands in for the shared httpx client; records every token-endpoint call."""

    def __init__(self, *responses):
        self.responses = list(responses)
        self.calls: list[dict] = []

    async def post(self, url, data=None, timeout=None):  # noqa: ASYNC109 - the httpx client's signature
        self.calls.append({"url": url, "data": data, "timeout": timeout})
        outcome = self.responses[min(len(self.calls) - 1, len(self.responses) - 1)]
        if isinstance(outcome, Exception):
            raise outcome
        return outcome


def json_response(status_code: int, body: dict) -> httpx.Response:
    return httpx.Response(status_code, json=body, request=httpx.Request("POST", "https://kc/t"))


def configured_settings(**overrides) -> Settings:
    values = {
        "oidc_issuer": "https://keycloak.example/realms/waggle",
        "oidc_client_id": "waggle",
        "oidc_client_secret": "client-secret",
    }
    values.update(overrides)
    return Settings.model_validate(values)


@pytest.fixture
def clock(monkeypatch) -> FakeClock:
    fake = FakeClock()
    monkeypatch.setattr(mod, "time", fake)
    return fake


@pytest.fixture
def keycloak(monkeypatch):
    """Patch the OIDC seam; returns a setter for the token-endpoint responses."""
    from waggle.integrations import oidc as oidc_integration

    async def metadata(_settings):
        return {"token_endpoint": "https://keycloak.example/token"}

    monkeypatch.setattr(oidc_integration, "get_oidc_metadata", metadata)

    def install(*responses) -> FakeHttp:
        http = FakeHttp(*responses)
        monkeypatch.setattr(oidc_integration, "get_http_client", lambda: http)
        return http

    return install


def detached_session(settings: Settings, refresh_token: str = "refresh-token") -> OidcSession:  # noqa: S107 - a stand-in token, not a credential
    """An OidcSession with encrypted tokens, not attached to a database."""
    from datetime import UTC, datetime, timedelta

    key = settings.secret_key.get_secret_value()
    return OidcSession(
        id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        refresh_token_encrypted=encrypt_oidc_token(refresh_token, key),
        access_token_encrypted=encrypt_oidc_token("access", key),
        id_token_encrypted=encrypt_oidc_token("id", key),
        expires_at=datetime.now(UTC) + timedelta(hours=1),
    )


@pytest.mark.asyncio
async def test_revalidation_is_off_when_the_interval_is_zero(clock, keycloak):
    settings = configured_settings(oidc_revalidate_interval_seconds=0)
    http = keycloak()
    await mod.revalidate(detached_session(settings), settings)
    assert http.calls == []


@pytest.mark.asyncio
async def test_an_instance_without_oidc_never_calls_out(clock, keycloak):
    settings = Settings.model_validate({})
    http = keycloak()
    await mod.revalidate(detached_session(settings), settings)
    assert http.calls == []


@pytest.mark.asyncio
async def test_a_live_session_passes_and_is_then_throttled(clock, keycloak):
    settings = configured_settings()
    http = keycloak(json_response(200, {"access_token": "new"}))
    oidc_session = detached_session(settings)

    await mod.revalidate(oidc_session, settings)
    assert len(http.calls) == 1
    assert http.calls[0]["data"]["grant_type"] == "refresh_token"
    assert http.calls[0]["data"]["refresh_token"] == "refresh-token"

    clock.advance(settings.oidc_revalidate_interval_seconds - 1)
    await mod.revalidate(oidc_session, settings)
    assert len(http.calls) == 1

    clock.advance(2)
    await mod.revalidate(oidc_session, settings)
    assert len(http.calls) == 2


@pytest.mark.asyncio
async def test_a_disabled_user_ends_the_session(clock, keycloak, session):
    settings = configured_settings()
    http = keycloak(json_response(400, {"error": "invalid_grant"}))

    user = User(oidc_sub=f"revoked-{uuid.uuid4()}", email="revoked@example.com")
    session.add(user)
    await session.flush()
    oidc_session = detached_session(settings)
    oidc_session.user_id = user.id
    session.add(oidc_session)
    await session.commit()

    with pytest.raises(mod.SessionRevokedError):
        await mod.revalidate(oidc_session, settings)

    from sqlalchemy import select

    rows = (
        (await session.execute(select(OidcSession).where(OidcSession.id == oidc_session.id)))
        .scalars()
        .all()
    )
    assert rows == []

    # A concurrent request that already read the row is refused from the
    # remembered outcome, without a second call to Keycloak.
    with pytest.raises(mod.SessionRevokedError):
        await mod.revalidate(oidc_session, settings)
    assert len(http.calls) == 1


@pytest.mark.asyncio
async def test_an_unreachable_keycloak_does_not_end_the_session(clock, keycloak):
    settings = configured_settings()
    http = keycloak(httpx.ConnectError("no route"))
    oidc_session = detached_session(settings)

    await mod.revalidate(oidc_session, settings)
    assert len(http.calls) == 1

    # Inside the retry floor: tolerated without another call.
    clock.advance(1)
    await mod.revalidate(oidc_session, settings)
    assert len(http.calls) == 1

    # Past the grace window the request is refused, but the session row stands.
    clock.advance(settings.oidc_revalidate_grace_seconds)
    with pytest.raises(mod.ProviderUnreachableError):
        await mod.revalidate(oidc_session, settings)


@pytest.mark.asyncio
async def test_keycloak_recovering_inside_the_grace_window_clears_the_failure(clock, keycloak):
    settings = configured_settings()
    http = keycloak(httpx.ConnectError("no route"), json_response(200, {}))
    oidc_session = detached_session(settings)

    await mod.revalidate(oidc_session, settings)
    clock.advance(mod._RETRY_INTERVAL_SECONDS + 1)
    await mod.revalidate(oidc_session, settings)
    assert len(http.calls) == 2

    # Back on the normal schedule: nothing is asked until the interval is up.
    clock.advance(1)
    await mod.revalidate(oidc_session, settings)
    assert len(http.calls) == 2


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "response",
    [
        json_response(500, {"error": "server_error"}),
        json_response(400, {"error": "invalid_client"}),
        httpx.Response(400, text="not json", request=httpx.Request("POST", "https://kc/t")),
    ],
)
async def test_a_refusal_that_is_not_invalid_grant_counts_as_unreachable(clock, keycloak, response):
    settings = configured_settings()
    keycloak(response)
    await mod.revalidate(detached_session(settings), settings)


@pytest.mark.asyncio
async def test_unreadable_metadata_counts_as_unreachable(clock, monkeypatch):
    from waggle.integrations import oidc as oidc_integration

    async def boom(_settings):
        raise httpx.ConnectError("discovery down")

    monkeypatch.setattr(oidc_integration, "get_oidc_metadata", boom)
    settings = configured_settings()
    await mod.revalidate(detached_session(settings), settings)


@pytest.mark.asyncio
async def test_metadata_without_a_token_endpoint_counts_as_unreachable(clock, monkeypatch):
    from waggle.integrations import oidc as oidc_integration

    async def metadata(_settings):
        return None

    monkeypatch.setattr(oidc_integration, "get_oidc_metadata", metadata)
    settings = configured_settings()
    await mod.revalidate(detached_session(settings), settings)


@pytest.mark.asyncio
async def test_a_session_without_a_refresh_token_is_left_alone(clock, keycloak):
    """What a provider that does not grant offline_access leaves us with."""
    settings = configured_settings()
    http = keycloak(json_response(200, {}))
    await mod.revalidate(detached_session(settings, refresh_token=""), settings)
    assert http.calls == []


@pytest.mark.asyncio
async def test_an_undecryptable_refresh_token_is_left_alone(clock, keycloak):
    settings = configured_settings()
    http = keycloak(json_response(200, {}))
    oidc_session = detached_session(settings)
    oidc_session.refresh_token_encrypted = b"not-a-fernet-token"
    await mod.revalidate(oidc_session, settings)
    assert http.calls == []


@pytest.mark.asyncio
async def test_two_requests_for_one_session_make_one_call(clock, monkeypatch):
    """The second waits on the lock and then finds the answer already in."""
    from waggle.integrations import oidc as oidc_integration

    async def metadata(_settings):
        return {"token_endpoint": "https://keycloak.example/token"}

    monkeypatch.setattr(oidc_integration, "get_oidc_metadata", metadata)

    released = asyncio.Event()
    calls = 0

    class SlowHttp:
        async def post(self, url, data=None, timeout=None):  # noqa: ASYNC109 - the httpx client's signature
            nonlocal calls
            calls += 1
            await released.wait()
            return json_response(200, {})

    monkeypatch.setattr(oidc_integration, "get_http_client", SlowHttp)

    settings = configured_settings()
    oidc_session = detached_session(settings)
    first = asyncio.create_task(mod.revalidate(oidc_session, settings))
    second = asyncio.create_task(mod.revalidate(oidc_session, settings))
    await asyncio.sleep(0)
    released.set()
    await asyncio.gather(first, second)
    assert calls == 1


@pytest.mark.asyncio
async def test_the_tracked_state_is_bounded(clock, keycloak, monkeypatch):
    settings = configured_settings()
    keycloak(json_response(200, {}))
    monkeypatch.setattr(mod, "_MAX_TRACKED_SESSIONS", 1)

    await mod.revalidate(detached_session(settings), settings)
    assert len(mod._states) == 1
    await mod.revalidate(detached_session(settings), settings)
    assert len(mod._states) == 1
