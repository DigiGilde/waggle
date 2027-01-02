"""Integration tests for the /api/sync endpoints.

Covers:
- GET /api/sync/status: nothing linked, the latest failure, and a success
  that came after it.
- POST /api/sync/{provider}: 400 for unknown provider.
- POST /api/sync/mattermost: 200 + background task scheduled.
"""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta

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


async def _link(session, user_id, **kw) -> ConnectedAccount:
    account = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url=kw.pop("base_url", "https://chat.example.com"),
        token_encrypted=b"x",
        meta={},
        status="ok",
        **kw,
    )
    session.add(account)
    await session.flush()
    return account


def _failure(user_id, account_id, *, ago: timedelta, error: str = "boom") -> SyncLog:
    at = utcnow() - ago
    return SyncLog(
        provider="mattermost",
        job_type="sync_poll",
        status="error",
        started_at=at - timedelta(seconds=2),
        finished_at=at,
        error_message=error,
        user_id=user_id,
        account_id=account_id,
    )


async def test_sync_status_reports_the_latest_failure(session, logged_in_client, user_id) -> None:
    account = await _link(session, user_id, last_verified_at=utcnow() - timedelta(hours=1))
    session.add(_failure(user_id, account.id, ago=timedelta(minutes=10), error="older"))
    await session.flush()
    session.add(_failure(user_id, account.id, ago=timedelta(minutes=5)))
    await session.commit()

    status = (await logged_in_client.get("/api/sync/status")).json()["mattermost"]
    assert status["last_status"] == "error"
    assert status["last_error"] == "boom"
    assert status["last_started_at"] < status["last_finished_at"]


async def test_sync_status_drops_a_failure_once_a_later_sync_succeeds(
    session, logged_in_client, user_id
) -> None:
    """A success leaves no row, so the old failure is still the newest one."""
    verified = utcnow() - timedelta(minutes=5)
    account = await _link(session, user_id, last_verified_at=verified)
    session.add(_failure(user_id, account.id, ago=timedelta(minutes=10)))
    await session.commit()

    status = (await logged_in_client.get("/api/sync/status")).json()["mattermost"]
    assert status["last_status"] == "success"
    assert status["last_error"] is None
    assert datetime.fromisoformat(status["last_finished_at"]) == verified


async def test_sync_status_reports_a_failure_of_a_server_that_never_answered(
    session, logged_in_client, user_id
) -> None:
    account = await _link(session, user_id)
    session.add(_failure(user_id, account.id, ago=timedelta(minutes=5)))
    await session.commit()

    status = (await logged_in_client.get("/api/sync/status")).json()["mattermost"]
    assert status["last_status"] == "error"


async def test_sync_status_ignores_a_failure_of_an_unlinked_server(
    session, logged_in_client, user_id
) -> None:
    session.add(_failure(user_id, None, ago=timedelta(minutes=5)))
    await session.commit()

    status = (await logged_in_client.get("/api/sync/status")).json()["mattermost"]
    assert status["last_status"] is None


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

    account = await _link(session, other.id, last_verified_at=utcnow() - timedelta(hours=1))
    session.add(_failure(other.id, account.id, ago=timedelta(), error="andermans foutmelding"))
    await session.flush()

    r = await logged_in_client.get("/api/sync/status")
    assert r.status_code == 200
    assert r.json()["mattermost"]["last_error"] is None
    assert r.json()["mattermost"]["last_finished_at"] is None
