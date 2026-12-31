"""Integration tests for /api/health (issue #120).

Covers:
- Default test setup (lifespan disabled): tasks all "absent" -> 200 ok.
- All four loops alive -> 200, every task "running".
- One loop crashed -> 503, status "degraded", that task reports "crashed".

DB-failure paths live in test_health_db_failure.py.
"""

from __future__ import annotations

import asyncio
import contextlib

import pytest

from waggle import sync_runner


async def test_health_returns_ok(client) -> None:
    r = await client.get("/api/health")
    assert r.status_code == 200
    data = r.json()
    assert data["status"] == "ok"
    assert data["db"] is True
    # enable_lifespan=False -> no background tasks were spawned for this test app.
    assert data["tasks"] == {
        "sync": "absent",
        "cleanup": "absent",
        "scheduled": "absent",
        "planned_status": "absent",
        "audit_purge": "absent",
        "jti_purge": "absent",
        "orphan_file_sweep": "absent",
        "retention_sweep": "absent",
        "session_purge": "absent",
    }


@pytest.fixture
async def alive_tasks(monkeypatch):
    """Pin the sync_runner loop globals to long-running asyncio.Tasks."""
    tasks: list[asyncio.Task] = []

    async def _idle() -> None:
        await asyncio.sleep(60)

    for attr in (
        "_loop_task",
        "_cleanup_loop_task",
        "_scheduled_loop_task",
        "_planned_status_loop_task",
        "_audit_purge_loop_task",
        "_jti_purge_loop_task",
        "_orphan_sweep_loop_task",
        "_retention_sweep_loop_task",
        "_session_purge_loop_task",
    ):
        t = asyncio.create_task(_idle())
        tasks.append(t)
        monkeypatch.setattr(sync_runner, attr, t)
    yield tasks
    for t in tasks:
        t.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await t


async def test_health_reports_all_tasks_running(client, alive_tasks) -> None:
    r = await client.get("/api/health")
    assert r.status_code == 200
    data = r.json()
    assert data["status"] == "ok"
    assert data["tasks"] == {
        "sync": "running",
        "cleanup": "running",
        "scheduled": "running",
        "planned_status": "running",
        "audit_purge": "running",
        "jti_purge": "running",
        "orphan_file_sweep": "running",
        "retention_sweep": "running",
        "session_purge": "running",
    }


async def test_health_returns_503_when_task_crashed(client, monkeypatch) -> None:
    async def _boom() -> None:
        raise RuntimeError("simulated crash")

    crashed = asyncio.create_task(_boom())
    # Drive the task to completion so .done() is True and .exception() is set.
    try:
        await crashed
    except RuntimeError:
        pass
    assert crashed.done()
    assert crashed.exception() is not None
    monkeypatch.setattr(sync_runner, "_cleanup_loop_task", crashed)

    r = await client.get("/api/health")
    assert r.status_code == 503
    data = r.json()
    assert data["status"] == "degraded"
    assert data["db"] is True
    assert data["tasks"]["cleanup"] == "crashed"
