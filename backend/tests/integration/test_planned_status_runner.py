"""The runner that sets planned statuses, against an in-memory Mattermost."""

from __future__ import annotations

import asyncio
import contextlib
from datetime import timedelta

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import select, text

from tests.conftest import test_schema_name as schema_name
from tests.integration.planned_status_helpers import FakeMattermost, add_account, install
from waggle.db import get_engine, get_session_factory, reset_engine_for_tests
from waggle.integrations.mattermost import (
    MattermostEmojiNotFoundError,
    MattermostError,
    MattermostTokenInvalidError,
    MMCustomStatus,
)
from waggle.models import Base, ConnectedAccount, PlannedStatus, User
from waggle.models.base import utcnow
from waggle.services import planned_status_runner as runner
from waggle.services import planned_status_service as service

HOUR = timedelta(hours=1)


@pytest_asyncio.fixture
async def db(monkeypatch):
    from waggle.config import get_settings

    monkeypatch.setenv("WAGGLE_DRY_RUN", "0")
    get_settings.cache_clear()
    reset_engine_for_tests()
    schema = schema_name()
    engine = get_engine()
    async with engine.begin() as conn:
        await conn.execute(text(f'CREATE SCHEMA IF NOT EXISTS "{schema}"'))
        await conn.run_sync(Base.metadata.create_all)
    async with get_session_factory()() as s:
        yield s
    async with engine.begin() as conn:
        await conn.execute(text(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE'))
    await engine.dispose()
    reset_engine_for_tests()
    get_settings.cache_clear()


@pytest.fixture
def mm(monkeypatch) -> FakeMattermost:
    fake = FakeMattermost()
    install(monkeypatch, fake)
    return fake


@pytest_asyncio.fixture
async def account(db) -> ConnectedAccount:
    user = User(oidc_sub="s", email="s@example.com", terms_accepted_at=utcnow(), terms_version=1)
    db.add(user)
    await db.flush()
    return await add_account(db, user.id)


async def _plan(db, account, start, end=None, **over) -> PlannedStatus:
    """`start` and `end` are offsets from now."""
    now = utcnow().replace(microsecond=0)
    row = PlannedStatus(
        **{
            "user_id": account.user_id,
            "account_id": account.id,
            "emoji": "palm_tree",
            "text": "Vakantie",
            "starts_at": now + start,
            "ends_at": now + end if end is not None else None,
        }
        | over
    )
    db.add(row)
    await db.commit()
    return row


async def _rows(db) -> list[PlannedStatus]:
    db.expire_all()
    q = select(PlannedStatus).order_by(PlannedStatus.starts_at)
    return list((await db.execute(q)).scalars().all())


async def test_a_due_status_is_set_without_telling_its_end(db, account, mm) -> None:
    await _plan(db, account, -timedelta(seconds=10), HOUR)
    await runner.run_one_tick()
    assert mm.status == MMCustomStatus("palm_tree", "Vakantie")
    [row] = await _rows(db)
    assert (row.state, row.next_attempt_at) == ("active", None)

    await runner.run_one_tick()
    assert len(mm.set_calls) == 1


async def test_a_future_status_waits(db, account, mm) -> None:
    await _plan(db, account, HOUR)
    await runner.run_one_tick()
    assert mm.set_calls == []


async def test_an_ended_status_is_cleared(db, account, mm) -> None:
    mm.status = MMCustomStatus("palm_tree", "Vakantie")
    await _plan(db, account, -2 * HOUR, -HOUR, state="active")
    await runner.run_one_tick()
    assert await _rows(db) == []
    assert mm.status is None


@pytest.mark.parametrize(
    "mine",
    [
        MMCustomStatus("rocket", "Zelf gezet"),
        # The same status, with an end the user gave it in Mattermost.
        MMCustomStatus("palm_tree", "Vakantie", utcnow() + HOUR),
    ],
)
async def test_an_end_leaves_alone_what_the_user_set(db, account, mm, mine) -> None:
    mm.status = mine
    await _plan(db, account, -2 * HOUR, -HOUR, state="active")
    await runner.run_one_tick()
    assert await _rows(db) == []
    assert mm.status == mine


async def test_an_end_is_retried_until_mattermost_answers(db, account, mm) -> None:
    mm.status = MMCustomStatus("palm_tree", "Vakantie")
    await _plan(db, account, -2 * HOUR, -HOUR, state="active")
    mm.errors = [httpx.ConnectError("x")]
    await runner.run_one_tick()
    [row] = await _rows(db)
    assert (row.state, row.attempts) == ("active", 1)
    # Not again before its turn.
    await runner.run_one_tick()
    assert mm.status is not None

    [row] = await _rows(db)
    row.next_attempt_at = utcnow() - timedelta(seconds=1)
    await db.commit()
    await runner.run_one_tick()
    assert mm.status is None
    assert await _rows(db) == []


async def test_an_end_mattermost_refuses_is_dropped(db, account, mm) -> None:
    await _plan(db, account, -2 * HOUR, -HOUR, state="active")
    mm.errors = [MattermostError("x", status_code=501)]
    await runner.run_one_tick()
    assert await _rows(db) == []


async def test_an_end_waits_for_a_new_token(db, account, mm) -> None:
    mm.status = MMCustomStatus("palm_tree", "Vakantie")
    await _plan(db, account, -2 * HOUR, -HOUR, state="active")
    mm.errors = [MattermostTokenInvalidError("x")]
    await runner.run_one_tick()
    await runner.run_one_tick()
    assert [r.state for r in await _rows(db)] == ["active"]
    assert mm.status is not None

    await db.refresh(account)
    account.status = "ok"
    await db.commit()
    await runner.run_one_tick()
    assert mm.status is None
    assert await _rows(db) == []


async def test_the_next_one_starts_where_the_last_one_ends(db, account, mm) -> None:
    mm.status = MMCustomStatus("palm_tree", "Een")
    await _plan(db, account, -2 * HOUR, -timedelta(minutes=1), text="Een", state="active")
    await _plan(db, account, -timedelta(minutes=1), HOUR, text="Twee")
    # The clearing fails, which must not keep the next one waiting.
    mm.errors = [httpx.ConnectError("x")]
    await runner.run_one_tick()
    assert mm.status == MMCustomStatus("palm_tree", "Twee")
    assert [(r.text, r.state) for r in await _rows(db)] == [("Twee", "active")]


async def test_a_start_missed_by_downtime_is_caught_up(db, account, mm) -> None:
    await _plan(db, account, -5 * HOUR, HOUR)
    await runner.run_one_tick()
    assert mm.status is not None


@pytest.mark.parametrize(
    ("start", "end", "detail"),
    [
        (-2 * HOUR, -HOUR, service.MISSED_DETAIL),
        (-timedelta(days=8), None, service.OPEN_ENDED_MISSED_DETAIL),
    ],
    ids=["ended", "too-old"],
)
async def test_a_period_missed_entirely_says_so(db, account, mm, start, end, detail) -> None:
    await _plan(db, account, start, end)
    await runner.run_one_tick()
    [row] = await _rows(db)
    assert (row.state, row.failure_detail) == ("failed", detail)
    assert mm.set_calls == []


async def test_a_lost_answer_is_no_failure(db, account, mm) -> None:
    await _plan(db, account, -HOUR, HOUR)
    mm.lose_answers = 1
    await runner.run_one_tick()
    [row] = await _rows(db)
    assert (row.state, row.attempts) == ("active", 0)


@pytest.mark.parametrize("later", [False, True], ids=["alone", "before-another-missed-one"])
async def test_a_status_that_showed_unknown_is_cleared_at_its_end(db, account, mm, later) -> None:
    row = await _plan(db, account, -2 * HOUR, -HOUR)
    if later:
        await _plan(db, account, -HOUR, -timedelta(minutes=1), text="Later")
    mm.status = MMCustomStatus(row.emoji, row.text)
    await runner.run_one_tick()
    assert mm.status is None
    assert [r.text for r in await _rows(db)] == (["Later"] if later else [])


async def test_a_missed_period_with_mattermost_down(db, account, mm) -> None:
    await _plan(db, account, -2 * HOUR, -HOUR)
    mm.errors = [httpx.ConnectError("boom")]
    await runner.run_one_tick()
    [row] = await _rows(db)
    assert (row.state, row.failure_detail) == ("failed", service.MISSED_DETAIL)


async def test_only_the_last_of_several_due_ones_is_set(db, account, mm) -> None:
    await _plan(db, account, -3 * HOUR, text="Een")
    await _plan(db, account, -2 * HOUR, text="Twee")
    await runner.run_one_tick()
    assert [s.text for s in mm.set_calls] == ["Twee"]
    assert [r.text for r in await _rows(db)] == ["Twee"]


async def test_a_missed_period_still_ends_the_open_one_before_it(db, account, mm) -> None:
    await _plan(db, account, -4 * HOUR, -3 * HOUR, text="Een")
    await _plan(db, account, -3 * HOUR, text="Twee")
    await _plan(db, account, -2 * HOUR, -HOUR, text="Drie")
    await runner.run_one_tick()
    assert mm.set_calls == []
    assert [(r.text, r.state) for r in await _rows(db)] == [("Een", "failed"), ("Drie", "failed")]


async def test_a_waiting_open_one_does_not_come_back_over_a_newer_one(db, account, mm) -> None:
    waiting = await _plan(db, account, -HOUR, text="Oud", attempts=1)
    newer = await _plan(db, account, -timedelta(minutes=1), HOUR, text="Nieuw")
    await _plan(db, account, 2 * HOUR, text="Later")
    await service.apply(db, account, newer)
    await db.commit()
    assert waiting.id not in [r.id for r in await _rows(db)]
    await runner.run_one_tick()
    assert mm.status is not None
    assert mm.status.text == "Nieuw"
    assert [r.text for r in await _rows(db)] == ["Nieuw", "Later"]


async def test_a_new_start_replaces_the_running_one(db, account, mm) -> None:
    await _plan(db, account, -3 * HOUR, text="Een", state="active")
    await _plan(db, account, -timedelta(minutes=1), text="Twee")
    await runner.run_one_tick()
    assert [(r.text, r.state) for r in await _rows(db)] == [("Twee", "active")]


async def test_an_expired_token_waits_for_the_new_one(db, account, mm) -> None:
    await _plan(db, account, -HOUR, HOUR)
    mm.errors = [MattermostTokenInvalidError("unauthorized")]
    await runner.run_one_tick()
    [row] = await _rows(db)
    assert row.state == "scheduled"
    await db.refresh(account)
    assert account.status == "expired"

    await runner.run_one_tick()
    assert len(mm.set_calls) == 1, "no calls while the token is known to be dead"

    account.status = "ok"
    await db.commit()
    await runner.run_one_tick()
    [row] = await _rows(db)
    assert row.state == "active"


async def test_a_transient_error_backs_off_and_retries(db, account, mm) -> None:
    row = await _plan(db, account, -HOUR, HOUR)
    mm.errors = [httpx.ConnectError("boom")]
    await runner.run_one_tick()
    await db.refresh(row)
    assert (row.state, row.attempts) == ("scheduled", 1)
    assert row.next_attempt_at is not None

    await runner.run_one_tick()
    assert len(mm.set_calls) == 1

    row.next_attempt_at = utcnow()
    row.attempts = 40
    await db.commit()
    mm.errors = [MattermostError("x", status_code=503)]
    await runner.run_one_tick()
    await db.refresh(row)
    assert row.next_attempt_at - utcnow() <= timedelta(minutes=15)

    row.next_attempt_at = utcnow()
    await db.commit()
    await runner.run_one_tick()
    await db.refresh(row)
    assert (row.state, row.next_attempt_at) == ("active", None)


@pytest.mark.parametrize(
    ("error", "detail"),
    [
        (MattermostError("x", status_code=501), service.DISABLED_DETAIL),
        (MattermostError("x", status_code=400), service.REFUSED_DETAIL),
    ],
)
async def test_a_refusal_is_final(db, account, mm, error, detail) -> None:
    await _plan(db, account, -HOUR, HOUR)
    mm.errors = [error]
    await runner.run_one_tick()
    [row] = await _rows(db)
    assert (row.state, row.failure_detail) == ("failed", detail)


async def test_an_emoji_that_is_gone_does_not_cost_the_text(db, account, mm) -> None:
    await _plan(db, account, -HOUR, HOUR)
    mm.errors = [MattermostEmojiNotFoundError("x")]
    await runner.run_one_tick()
    [row] = await _rows(db)
    assert (row.state, row.emoji) == ("active", service.FALLBACK_EMOJI)
    assert mm.status == MMCustomStatus(row.emoji, row.text)


async def test_an_emoji_that_is_gone_without_text_fails(db, account, mm) -> None:
    await _plan(db, account, -HOUR, HOUR, text="")
    mm.errors = [MattermostEmojiNotFoundError("x")]
    await runner.run_one_tick()
    [row] = await _rows(db)
    assert (row.state, row.failure_detail) == ("failed", service.EMOJI_DETAIL)


async def test_the_runner_waits_for_a_change_in_progress(db, account, mm) -> None:
    await _plan(db, account, -HOUR, HOUR)
    await service.lock_account(db, account.id)
    tick = asyncio.create_task(runner.run_one_tick())
    done, _ = await asyncio.wait({tick}, timeout=0.3)
    assert not done
    for row in await service.list_rows(db, account.user_id):
        await db.delete(row)
    await db.commit()
    await tick
    assert mm.set_calls == []


async def test_one_broken_server_does_not_stop_the_others(db, account, mm, monkeypatch) -> None:
    other = await add_account(db, account.user_id, "https://two.example.com")
    await _plan(db, account, -HOUR, HOUR)
    await _plan(db, other, -HOUR, HOUR)
    real = service.settle_due

    async def settle(session, account_id):
        if account_id == account.id:
            raise RuntimeError("boom")
        await real(session, account_id)

    monkeypatch.setattr(service, "settle_due", settle)
    broken = account.id
    await runner.run_one_tick()
    states = {r.account_id: r.state for r in await _rows(db)}
    assert states.pop(broken) == "scheduled"
    assert list(states.values()) == ["active"]


async def test_an_account_unlinked_meanwhile(db, account, mm, monkeypatch) -> None:
    await _plan(db, account, -HOUR, HOUR)

    async def gone(*_a, **_kw):
        return None

    async with get_session_factory()() as other:
        monkeypatch.setattr(other, "get", gone)
        await service.settle_due(other, account.id)
    assert mm.set_calls == []


async def test_the_loop_survives_a_failing_tick(monkeypatch) -> None:
    from waggle.config import get_settings

    monkeypatch.setenv("WAGGLE_DRY_RUN", "0")
    get_settings.cache_clear()
    monkeypatch.setattr(runner, "PLANNED_STATUS_TICK_SECONDS", 0)
    ticks = 0
    twice = asyncio.Event()

    async def tick() -> None:
        nonlocal ticks
        ticks += 1
        if ticks == 1:
            raise RuntimeError("boom")
        twice.set()
        await asyncio.Event().wait()

    monkeypatch.setattr(runner, "run_one_tick", tick)
    task = asyncio.create_task(runner.planned_status_loop())
    await asyncio.wait_for(twice.wait(), 5)
    task.cancel()
    with contextlib.suppress(asyncio.CancelledError):
        await task
    assert task.cancelled()
    get_settings.cache_clear()


async def test_the_loop_is_off_in_dry_run(monkeypatch) -> None:
    from waggle.config import get_settings

    monkeypatch.setenv("WAGGLE_DRY_RUN", "1")
    get_settings.cache_clear()
    await asyncio.wait_for(runner.planned_status_loop(), 1)
    get_settings.cache_clear()
