"""Failed security events reach the audit trail or the pod log.

A log-only refusal is asserted twice: the line is there, and the table stayed
empty. That second half is what rots silently - adding an emit_event to a
floodable refusal looks like an improvement until a flood writes a row per
request.
"""

from __future__ import annotations

from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from structlog.testing import CapturingLogger

from waggle import security_events
from waggle.models import AuditEvent
from waggle.models.audit_event import AuditEventType

ISSUER = "https://keycloak.example.com/realms/waggle"


@pytest.fixture(autouse=True)
def _fresh_throttle(monkeypatch):
    """The throttle is process-wide; one test must not silence the next."""
    monkeypatch.setattr(security_events, "_last_audited", {})


@pytest.fixture
def security_log(monkeypatch) -> CapturingLogger:
    cap = CapturingLogger()
    monkeypatch.setattr(security_events, "log", cap)
    return cap


def _events(cap: CapturingLogger, action: str) -> list[dict]:
    return [c.kwargs for c in cap.calls if c.args == (action,)]


async def _rows(session, event_type: AuditEventType) -> list[AuditEvent]:
    return list(
        (await session.execute(select(AuditEvent).where(AuditEvent.event_type == event_type)))
        .scalars()
        .all()
    )


async def _failed_callback(app) -> int:
    """Drive one OIDC callback whose token exchange blows up."""
    with patch("waggle.api.auth.get_oauth") as mock_get_oauth:
        mock_oauth = MagicMock()
        mock_oauth.keycloak.authorize_access_token = AsyncMock(
            side_effect=Exception("state mismatch")
        )
        mock_get_oauth.return_value = mock_oauth
        async with AsyncClient(
            transport=ASGITransport(app=app),
            base_url="http://testserver",
            headers={"Origin": "http://localhost:5173"},
        ) as c:
            return (await c.get("/api/auth/callback")).status_code


async def test_a_failed_login_is_audited_with_origin_and_no_actor(
    app_with_session, session, security_log
) -> None:
    assert await _failed_callback(app_with_session) == 400

    rows = await _rows(session, AuditEventType.LOGIN_FAILED)
    assert len(rows) == 1
    assert rows[0].user_id is None, "a failed callback has no verified identity to name"
    assert rows[0].ip_hash is not None
    assert len(rows[0].ip_hash) == 32
    assert rows[0].detail_json["reason"] == "token_exchange"
    assert _events(security_log, "login_failed")[0]["result"] == "refused"


async def test_a_repeated_failure_from_one_origin_costs_one_row_and_two_lines(
    app_with_session, session, security_log
) -> None:
    """The throttle bounds the table, not the log: the flood stays reconstructable."""
    assert await _failed_callback(app_with_session) == 400
    assert await _failed_callback(app_with_session) == 400

    assert len(await _rows(session, AuditEventType.LOGIN_FAILED)) == 1
    assert len(_events(security_log, "login_failed")) == 2


async def test_a_rotated_origin_still_costs_one_row(
    app_with_session, session, security_log
) -> None:
    """The throttle key must not widen with the client address.

    Until a deployment shows otherwise the client address is treated as
    caller-chosen (docs/security.md), so an origin in the key would be one row
    per attempt - the write the throttle exists to prevent.
    """
    origin = {"value": "a" * 32}
    with patch("waggle.api.auth._ip_hash", new=lambda *a, **kw: origin["value"]):
        assert await _failed_callback(app_with_session) == 400
        origin["value"] = "b" * 32
        assert await _failed_callback(app_with_session) == 400

        rows = await _rows(session, AuditEventType.LOGIN_FAILED)
        assert len(rows) == 1
        assert rows[0].ip_hash == "a" * 32, "the row still carries an origin, as an indication"
        assert rows[0].detail_json["occurrences_this_process"] == 1
        assert len(_events(security_log, "login_failed")) == 2

        # The next window's row reports what this one suppressed, and how many
        # origins it came from - the rotation, without the addresses.
        security_events._last_audited["login_failed:token_exchange"].row_at -= 301
        origin["value"] = "c" * 32
        assert await _failed_callback(app_with_session) == 400

    details = [row.detail_json for row in await _rows(session, AuditEventType.LOGIN_FAILED)]
    assert len(details) == 2
    latest = max(details, key=lambda d: d["occurrences_this_process"])
    assert latest["occurrences_this_process"] == 2
    assert latest["distinct_origins_this_process"] == 2
    assert latest["distinct_origins_capped"] is False


async def test_an_id_token_that_does_not_validate_is_audited_with_its_own_reason(
    app_with_session, session
) -> None:
    with (
        patch("waggle.api.auth.get_oauth") as mock_get_oauth,
        patch("waggle.api.auth.get_jwks", new_callable=AsyncMock) as mock_get_jwks,
        patch("waggle.api.auth.validate_id_token", return_value=None),
    ):
        mock_oauth = MagicMock()
        mock_oauth.keycloak.authorize_access_token = AsyncMock(
            return_value={"id_token": "malformed.token.here", "expires_in": 300}
        )
        mock_get_oauth.return_value = mock_oauth
        mock_get_jwks.return_value = MagicMock()
        async with AsyncClient(
            transport=ASGITransport(app=app_with_session),
            base_url="http://testserver",
            headers={"Origin": "http://localhost:5173"},
        ) as c:
            r = await c.get("/api/auth/callback")

    assert r.status_code == 401
    rows = await _rows(session, AuditEventType.LOGIN_FAILED)
    assert [row.detail_json["reason"] for row in rows] == ["id_token_invalid"]


async def test_a_rejected_origin_is_logged_and_never_audited(
    app_with_session, session, security_log
) -> None:
    async with AsyncClient(
        transport=ASGITransport(app=app_with_session),
        base_url="http://testserver",
        headers={"Origin": "http://evil.example"},
    ) as c:
        r = await c.post("/api/cards/00000000-0000-0000-0000-000000000000/notes", json={})

    assert r.status_code == 403
    line = _events(security_log, "csrf_blocked")[0]
    assert line["reason"] == "origin_not_allowed"
    assert line["rejected_origin"] == "http://evil.example"
    assert await _rows(session, AuditEventType.LOGIN_FAILED) == []
    assert (await session.execute(select(AuditEvent))).scalars().all() == []


async def test_a_cross_site_fetch_is_logged_with_its_own_reason(
    app_with_session, security_log
) -> None:
    async with AsyncClient(
        transport=ASGITransport(app=app_with_session),
        base_url="http://testserver",
        headers={"Origin": "http://localhost:5173", "Sec-Fetch-Site": "cross-site"},
    ) as c:
        r = await c.post("/api/cards/00000000-0000-0000-0000-000000000000/notes", json={})

    assert r.status_code == 403
    assert _events(security_log, "csrf_blocked")[0]["reason"] == "sec_fetch_site_cross_site"


async def test_a_refused_session_cookie_is_logged_and_never_audited(
    client, session, security_log
) -> None:
    client.cookies.set("waggle_session", "not-a-signed-cookie")
    try:
        r = await client.get("/api/settings")
    finally:
        client.cookies.clear()

    assert r.status_code == 401
    assert _events(security_log, "session_refused")[0]["reason"] == "signature"
    assert (await session.execute(select(AuditEvent))).scalars().all() == []


async def test_an_ssrf_refusal_is_logged_with_the_host_and_not_the_url(security_log) -> None:
    from waggle.security import validate_base_url_safe

    with pytest.raises(ValueError, match="internal/private"):
        validate_base_url_safe("https://127.0.0.1/chat/secret-path")

    line = _events(security_log, "ssrf_blocked")[0]
    assert line["object"] == "127.0.0.1"
    assert line["reason"] == "internal_address"


@pytest.mark.parametrize(
    ("resolved", "reason"),
    [
        (["100.64.0.1"], "blocked_network"),
        (["not-an-address"], "unusable_address"),
        ([], "unresolvable_host"),
    ],
)
async def test_each_ssrf_refusal_path_logs_its_own_reason(
    security_log, monkeypatch, resolved: list[str], reason: str
) -> None:
    """The reasons the resolution rewrite added, one line each."""
    from waggle import security

    monkeypatch.setattr(security, "_resolve_host", lambda host: resolved)
    with pytest.raises(ValueError):
        security.validate_base_url_safe("https://host.example.com/chat")

    line = _events(security_log, "ssrf_blocked")[0]
    assert line["object"] == "host.example.com"
    assert line["reason"] == reason


async def test_a_hostname_that_does_not_resolve_is_logged_as_unresolvable(
    security_log, monkeypatch
) -> None:
    import socket

    from waggle import security

    def _boom(*args, **kwargs):
        raise socket.gaierror("nodename nor servname provided")

    monkeypatch.setattr(security, "_getaddrinfo", _boom)
    with pytest.raises(ValueError):
        security.validate_base_url_safe("https://nope.example.invalid/chat")

    assert _events(security_log, "ssrf_blocked")[0]["reason"] == "unresolvable_host"
