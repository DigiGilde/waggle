"""The pod's own scrubbed request log + oidc_sessions.last_seen_at.

One INFO line per API request with status, duration and the pseudonymous
user/session ids - no query strings (the path binding already excludes them)
and no client IP. Health probes are skipped.

Asserted via a CapturingLogger swapped in for the module logger:
configure_logging sets cache_logger_on_first_use, which makes structlog's
capture_logs miss events once the real logger has fired.
"""

from structlog.testing import CapturingLogger

from waggle.api import middleware as middleware_module
from waggle.auth import sign_session
from waggle.config import get_settings


def _capture(monkeypatch) -> CapturingLogger:
    cap = CapturingLogger()
    monkeypatch.setattr(middleware_module, "log", cap)
    return cap


def _request_calls(cap: CapturingLogger) -> list[dict]:
    return [c.kwargs for c in cap.calls if c.method_name == "info" and c.args == ("request",)]


async def test_api_request_emits_scrubbed_log_line(
    logged_in_oidc_client, oidc_user, oidc_session_for_user, monkeypatch
) -> None:
    cap = _capture(monkeypatch)
    r = await logged_in_oidc_client.get("/api/settings")
    assert r.status_code == 200
    calls = _request_calls(cap)
    assert len(calls) == 1
    line = calls[0]
    assert line["status"] == 200
    assert isinstance(line["duration_ms"], int)
    assert line["user"] == str(oidc_user.id)
    assert line["sid"] == str(oidc_session_for_user.id)


async def test_health_requests_are_not_logged(client, monkeypatch) -> None:
    cap = _capture(monkeypatch)
    r = await client.get("/api/health")
    assert r.status_code == 200
    assert _request_calls(cap) == []


async def test_anonymous_request_logs_without_identity(client, monkeypatch) -> None:
    cap = _capture(monkeypatch)
    r = await client.get("/api/cards")
    assert r.status_code == 401
    calls = _request_calls(cap)
    assert len(calls) == 1
    assert calls[0]["status"] == 401
    assert "user" not in calls[0]
    assert "sid" not in calls[0]


async def test_malformed_session_id_is_ignored(client, oidc_user) -> None:
    """Auth rejects the phantom session (401); the middleware's last-seen
    write must survive the unparseable sid rather than 500."""
    settings = get_settings()
    token = sign_session(
        settings.secret_key.get_secret_value(),
        {"user_id": str(oidc_user.id), "oidc_session_id": "not-a-uuid"},
    )
    client.cookies.set("waggle_session", token)
    r = await client.get("/api/settings")
    assert r.status_code == 401
    client.cookies.clear()


async def test_request_touches_session_last_seen(
    logged_in_oidc_client, session, oidc_session_for_user, monkeypatch
) -> None:
    monkeypatch.setattr(middleware_module, "_last_seen_written", {})
    await session.commit()  # the middleware writes from its own transaction

    r = await logged_in_oidc_client.get("/api/settings")
    assert r.status_code == 200
    await session.refresh(oidc_session_for_user)
    first = oidc_session_for_user.last_seen_at
    assert first is not None

    # Within the throttle window the second request does not write again.
    r = await logged_in_oidc_client.get("/api/settings")
    assert r.status_code == 200
    await session.refresh(oidc_session_for_user)
    assert oidc_session_for_user.last_seen_at == first

    # An aged throttle entry writes again.
    middleware_module._last_seen_written[str(oidc_session_for_user.id)] -= 61
    r = await logged_in_oidc_client.get("/api/settings")
    assert r.status_code == 200
    await session.refresh(oidc_session_for_user)
    assert oidc_session_for_user.last_seen_at != first


async def test_last_seen_write_failure_is_swallowed(
    logged_in_oidc_client, session, monkeypatch
) -> None:
    monkeypatch.setattr(middleware_module, "_last_seen_written", {})
    await session.commit()

    def _boom():
        raise RuntimeError("db down")

    monkeypatch.setattr(middleware_module, "session_scope", _boom)
    r = await logged_in_oidc_client.get("/api/settings")
    assert r.status_code == 200
