"""Integration tests for /api/health when the DB ping fails.

The happy path is covered in test_health.py. Here we induce a synthetic
DB error so the `except Exception` branch in api/health.py is exercised.
Together they reach 100% coverage of api/health.py.
"""

from __future__ import annotations

import pytest


async def test_health_returns_degraded_when_session_execute_raises(
    client, session, monkeypatch
) -> None:
    """If session.execute raises, the endpoint must return 503 + status=degraded."""

    async def _broken_execute(*args, **kwargs):
        raise RuntimeError("simulated DB outage")

    monkeypatch.setattr(session, "execute", _broken_execute)

    r = await client.get("/api/health")
    assert r.status_code == 503
    body = r.json()
    assert body["status"] == "degraded"
    assert body["db"] is False
    # Background-task statuses are still reported; in tests lifespan is off.
    assert set(body["tasks"].keys()) == {
        "sync",
        "cleanup",
        "scheduled",
        "planned_status",
        "audit_purge",
        "jti_purge",
        "orphan_file_sweep",
        "retention_sweep",
        "session_purge",
    }


@pytest.mark.parametrize(
    "exc",
    [
        ConnectionError("upstream down"),
        TimeoutError("query timed out"),
    ],
)
async def test_health_swallows_arbitrary_db_exceptions(client, session, monkeypatch, exc) -> None:
    async def _broken_execute(*args, **kwargs):
        raise exc

    monkeypatch.setattr(session, "execute", _broken_execute)

    r = await client.get("/api/health")
    assert r.status_code == 503
    body = r.json()
    assert body["status"] == "degraded"
    assert body["db"] is False
