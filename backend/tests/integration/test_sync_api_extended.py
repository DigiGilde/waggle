"""Integration tests for the /api/sync endpoints.

Covers:
- GET /api/sync/status with no SyncLog rows -> nullable fields.
- GET /api/sync/status with the latest SyncLog returned via _latest_log.
- POST /api/sync/{provider}: 400 for unknown provider.
- POST /api/sync/mattermost: 200 + background task scheduled.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

from waggle.models import ConnectedAccount, SyncLog, User
from waggle.models.base import utcnow


async def test_sync_status_returns_null_when_no_logs(logged_in_client) -> None:
    r = await logged_in_client.get("/api/sync/status")
    assert r.status_code == 200
    body = r.json()
    assert body["mattermost"]["provider"] == "mattermost"
    assert body["mattermost"]["last_started_at"] is None
    assert body["mattermost"]["last_finished_at"] is None
    assert body["mattermost"]["last_status"] is None
    assert body["mattermost"]["last_error"] is None


async def test_sync_status_returns_latest_finished_log(session, logged_in_client, user_id) -> None:
    """_latest_log filters by finished_at IS NOT NULL and orders DESC by id."""
    # An older finished log; should be ignored.
    older = SyncLog(
        provider="mattermost",
        job_type="sync_poll",
        status="success",
        items_imported=0,
        items_updated=0,
        finished_at=utcnow() - timedelta(hours=1),
        error_message=None,
        user_id=user_id,
    )
    session.add(older)
    await session.flush()

    # The latest finished log -> the one returned.
    latest = SyncLog(
        provider="mattermost",
        job_type="sync_poll",
        status="error",
        items_imported=0,
        items_updated=0,
        finished_at=utcnow(),
        error_message="boom",
        user_id=user_id,
    )
    session.add(latest)
    await session.flush()

    # An unfinished log row must be skipped by the IS NOT NULL filter.
    unfinished = SyncLog(
        provider="mattermost",
        job_type="sync_poll",
        status="success",
        items_imported=0,
        items_updated=0,
        finished_at=None,
        error_message=None,
        user_id=user_id,
    )
    session.add(unfinished)
    await session.flush()
    await session.commit()

    r = await logged_in_client.get("/api/sync/status")
    assert r.status_code == 200
    body = r.json()
    assert body["mattermost"]["last_status"] == "error"
    assert body["mattermost"]["last_error"] == "boom"
    assert body["mattermost"]["last_finished_at"] is not None


async def test_trigger_sync_unknown_provider_returns_400(logged_in_client) -> None:
    r = await logged_in_client.post("/api/sync/slack")
    assert r.status_code == 400
    assert r.json()["detail"] == "unknown provider"


async def test_trigger_sync_mattermost_schedules_background_task(
    logged_in_client, monkeypatch
) -> None:
    """Trigger returns 200 and arranges trigger_provider_sync as a background task.

    We patch the function on its module so the actual sync work does not run
    against MM during the test.
    """
    captured: dict = {}

    from waggle import sync_runner

    async def fake_trigger(user_id: str, provider: str) -> None:
        captured["user_id"] = user_id
        captured["provider"] = provider

    monkeypatch.setattr(sync_runner, "trigger_provider_sync", fake_trigger)

    r = await logged_in_client.post("/api/sync/mattermost")
    assert r.status_code == 200
    assert r.json() == {"triggered": True, "provider": "mattermost"}
    # BackgroundTasks runs after the response; the patched fn should have been called.
    assert captured.get("provider") == "mattermost"
    assert captured.get("user_id")


async def test_sync_status_filters_unfinished_only(session, logged_in_client, user_id) -> None:
    """If only unfinished logs exist, response treats it as 'no logs'."""
    unfinished = SyncLog(
        provider="mattermost",
        job_type="sync_poll",
        status="success",
        items_imported=0,
        items_updated=0,
        finished_at=None,
        error_message=None,
        started_at=datetime.now(UTC),
        user_id=user_id,
    )
    session.add(unfinished)
    await session.flush()
    await session.commit()

    r = await logged_in_client.get("/api/sync/status")
    assert r.status_code == 200
    body = r.json()
    assert body["mattermost"]["last_finished_at"] is None
    assert body["mattermost"]["last_status"] is None


async def test_trigger_account_sync_schedules_background_task(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    from waggle import sync_runner

    acc = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url="https://chat.example.com",
        token_encrypted=b"x",
        meta={},
        status="ok",
    )
    session.add(acc)
    await session.flush()

    captured: dict = {}

    async def fake_trigger(uid: str, aid: str) -> None:
        captured["uid"] = uid
        captured["aid"] = aid

    monkeypatch.setattr(sync_runner, "trigger_account_sync", fake_trigger)

    r = await logged_in_client.post(f"/api/sync/account/{acc.id}")
    assert r.status_code == 200
    assert r.json() == {"triggered": True, "account_id": str(acc.id)}
    assert captured == {"uid": user_id, "aid": acc.id}


async def test_trigger_account_sync_unknown_account_returns_404(logged_in_client) -> None:
    r = await logged_in_client.post(f"/api/sync/account/{uuid.uuid4()}")
    assert r.status_code == 404


async def test_sync_status_does_not_leak_another_users_log(session, logged_in_client) -> None:
    """The status endpoint scopes on user_id, not just on provider.

    Without that filter the newest row in the whole table wins, so one tenant
    reads another's sync time, status and error message.
    """
    other = User(
        oidc_sub="sync-leak-probe-sub",
        email="other@example.com",
        terms_accepted_at=utcnow(),
        terms_version=1,
    )
    session.add(other)
    await session.flush()

    session.add(
        SyncLog(
            provider="mattermost",
            job_type="sync_poll",
            status="error",
            items_imported=0,
            items_updated=0,
            finished_at=utcnow(),
            error_message="andermans foutmelding",
            user_id=other.id,
        )
    )
    await session.flush()

    r = await logged_in_client.get("/api/sync/status")
    assert r.status_code == 200
    assert r.json()["mattermost"]["last_error"] is None
    assert r.json()["mattermost"]["last_finished_at"] is None
