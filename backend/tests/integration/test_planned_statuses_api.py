"""The Status page's endpoints, against an in-memory Mattermost."""

from __future__ import annotations

import asyncio
import uuid
from datetime import datetime, timedelta

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import select
from sqlalchemy.exc import DBAPIError

from tests.integration.planned_status_helpers import FakeMattermost, add_account, at, install
from waggle.config import get_settings
from waggle.db import session_scope
from waggle.integrations.mattermost import (
    MattermostEmojiNotFoundError,
    MattermostError,
    MattermostTokenInvalidError,
    MMCustomStatus,
)
from waggle.models import PlannedStatus, User
from waggle.models.base import utcnow
from waggle.services import planned_status_service as service

URL = "/api/planned-statuses"


@pytest.fixture
def mm(monkeypatch) -> FakeMattermost:
    fake = FakeMattermost()
    install(monkeypatch, fake)
    return fake


@pytest_asyncio.fixture
async def account(session, app_with_session):
    user = (await session.execute(select(User))).scalar_one()
    return await add_account(session, user.id)


@pytest_asyncio.fixture
async def api(logged_in_client, mm):
    return logged_in_client


def _body(start: datetime | None = None, end: datetime | None = None, **over) -> dict:
    return {
        "emoji": "palm_tree",
        "text": "Vakantie",
        "starts_at": start.isoformat() if start else None,
        "ends_at": end.isoformat() if end else None,
    } | over


async def _create(api, account, start=None, end=None, **over) -> httpx.Response:
    return await api.post(URL, json=_body(start, end, account_ids=[str(account.id)], **over))


async def _planned(api, account, start=None, end=None, **over) -> dict:
    r = await _create(api, account, start, end, **over)
    assert r.status_code == 201, r.text
    return r.json()["items"][0]


async def _states(api) -> list[tuple[str, str]]:
    items = (await api.get(URL)).json()["items"]
    return [(i["text"], i["state"]) for i in items]


async def test_plan_for_later(api, account, mm) -> None:
    item = await _planned(api, account, at(0), at(30), text="  Tot\n maandag  ")
    assert item["text"] == "Tot maandag"
    assert (item["state"], item["waiting_for"], item["failure_detail"]) == ("scheduled", None, None)
    assert mm.set_calls == []
    assert (await api.get(URL)).json()["items"] == [item]


async def test_starting_now_sets_it_at_once(api, account, mm) -> None:
    item = await _planned(api, account, None, at(0))
    assert item["state"] == "active"
    # The end stays with Waggle: Mattermost would show it to everyone.
    assert mm.status == MMCustomStatus("palm_tree", "Vakantie")

    current = (await api.get("/api/custom-status")).json()["items"]
    assert current == [
        {
            "account_id": str(account.id),
            "status": {
                "emoji": "palm_tree",
                "text": "Vakantie",
                "expires_at": "2030-06-01T12:00:00Z",
            },
            "planned_status_id": item["id"],
            "problem": None,
        }
    ]


async def test_a_start_that_just_passed_is_now(api, account) -> None:
    item = await _planned(api, account, utcnow() - timedelta(minutes=2))
    assert item["state"] == "active"


async def test_several_servers_at_once(api, session, account, mm) -> None:
    other = await add_account(session, account.user_id, "https://two.example.com")
    ids = [str(account.id), str(other.id), str(account.id)]
    r = await api.post(URL, json=_body(at(0), account_ids=ids))
    assert {i["account_id"] for i in r.json()["items"]} == {str(account.id), str(other.id)}
    assert len(r.json()["items"]) == 2


async def test_slow_servers_are_left_to_the_runner(api, session, account, mm, monkeypatch) -> None:
    other = await add_account(session, account.user_id, "https://b.example.com")
    monkeypatch.setattr(service, "REQUEST_SECONDS", 0.2)

    async def slow() -> None:
        await asyncio.sleep(0.3)

    mm.before_set = slow
    r = await api.post(URL, json=_body(account_ids=[str(account.id), str(other.id)]))
    items = r.json()["items"]
    assert [(i["state"], i["waiting_for"]) for i in items] == [
        ("active", None),
        ("scheduled", "retry"),
    ]
    await service.settle_due(session, uuid.UUID(items[1]["account_id"]))
    await session.commit()
    assert [state for _, state in await _states(api)] == ["active", "active"]


async def test_a_check_that_hangs_is_cut_off(api, account, mm, monkeypatch) -> None:
    monkeypatch.setattr(service, "CHECK_SECONDS", 0.05)
    mm.lose_answers = 1

    async def hang() -> None:
        await asyncio.sleep(5)

    monkeypatch.setattr(mm, "get_custom_status", hang)
    assert (await _planned(api, account))["waiting_for"] == "retry"


async def test_a_server_that_hangs_counts_as_busy_with_the_old_one(
    api, account, mm, monkeypatch
) -> None:
    await _planned(api, account, None, at(0))
    monkeypatch.setattr(service, "CHECK_SECONDS", 0.05)

    async def hang() -> None:
        await asyncio.sleep(5)

    monkeypatch.setattr(mm, "get_custom_status", hang)
    r = await _create(api, account)
    assert (r.status_code, r.json()["detail"]) == (409, service.RUNNING_DETAIL)


async def test_a_clash_on_one_server_plans_nothing(api, session, account) -> None:
    other = await add_account(session, account.user_id, "https://two.example.com")
    await _planned(api, other, at(0), at(30))
    ids = [str(account.id), str(other.id)]
    r = await api.post(URL, json=_body(at(10), at(20), account_ids=ids))
    assert (r.status_code, r.json()["detail"]) == (409, service.OVERLAP_DETAIL)
    await session.rollback()
    assert len((await api.get(URL)).json()["items"]) == 1


@pytest.mark.parametrize(
    "over",
    [
        {"emoji": ""},
        {"emoji": "🌴"},
        {"text": "x" * 101},
        {"starts_at": "2030-06-01T12:00:00"},
        {"starts_at": at(10).isoformat(), "ends_at": at(10).isoformat()},
        {"ends_at": "2020-01-01T00:00:00Z"},
        {"account_ids": []},
    ],
)
async def test_invalid_input(api, account, over) -> None:
    r = await api.post(URL, json=_body(account_ids=[str(account.id)]) | over)
    assert r.status_code == 422


async def test_an_account_that_is_not_yours(api, account) -> None:
    r = await api.post(URL, json=_body(at(0), account_ids=[str(uuid.uuid4())]))
    assert r.status_code == 404


async def test_someone_elses_rows_are_invisible(api, session, account) -> None:
    user = User(oidc_sub="x", email="x@example.com", terms_accepted_at=utcnow(), terms_version=1)
    session.add(user)
    await session.flush()
    theirs = await add_account(session, user.id)
    row = PlannedStatus(
        user_id=user.id, account_id=theirs.id, emoji="house", text="", starts_at=at(0)
    )
    session.add(row)
    await session.commit()
    assert (await api.get(URL)).json()["items"] == []
    assert (await api.put(f"{URL}/{row.id}", json=_body(at(5)))).status_code == 404
    assert (await api.delete(f"{URL}/{row.id}")).status_code == 404
    assert (await api.delete(f"/api/custom-status/{theirs.id}")).status_code == 404


@pytest.mark.parametrize(
    ("first", "second", "clash"),
    [
        ((at(0), at(30)), (at(30), at(40)), False),
        ((at(30), at(40)), (at(0), at(30)), False),
        ((at(0), at(30)), (at(29), at(40)), True),
        ((at(20), at(30)), (at(0), at(40)), True),
        # Without an end: lasts until the next one starts.
        ((at(0), None), (at(10), at(20)), False),
        ((at(10), at(20)), (at(0), None), False),
        ((at(0), None), (at(10), None), False),
        ((at(0), at(30)), (at(10), None), True),
        ((at(0), None), (at(0), at(20)), True),
    ],
)
def test_which_periods_clash(first, second, clash) -> None:
    assert service.periods_clash(*first, *second) is clash
    assert service.periods_clash(*second, *first) is clash


async def test_not_too_many(api, account, monkeypatch) -> None:
    monkeypatch.setattr(service, "MAX_PER_ACCOUNT", 1)
    await _planned(api, account, at(0), at(1))
    r = await _create(api, account, at(2), at(3))
    assert (r.status_code, r.json()["detail"]) == (409, service.TOO_MANY_DETAIL)


async def test_a_failed_one_frees_its_period_but_counts(api, account, mm, monkeypatch) -> None:
    monkeypatch.setattr(service, "MAX_PER_ACCOUNT", 2)
    mm.errors = [MattermostError("nee", status_code=400)]
    assert (await _planned(api, account, None, at(1)))["state"] == "failed"
    assert (await _planned(api, account, None, at(1)))["state"] == "active"
    r = await _create(api, account, at(2), at(3))
    assert (r.status_code, r.json()["detail"]) == (409, service.TOO_MANY_DETAIL)


async def test_over_a_running_one(api, account, mm) -> None:
    await _planned(api, account, None, at(0))
    r = await _create(api, account, None, at(5))
    assert (r.status_code, r.json()["detail"]) == (409, service.RUNNING_DETAIL)

    # No answer: assume it still runs.
    mm.errors = [httpx.ReadTimeout("x")]
    assert (await _create(api, account, None, at(5))).status_code == 409

    # The user changed it in Mattermost, so there is nothing left to protect.
    mm.status = MMCustomStatus("rocket", "Zelf gezet")
    item = await _planned(api, account, None, at(5), text="Nieuw")
    assert await _states(api) == [("Nieuw", "active")]
    assert item["state"] == "active"


async def test_change_a_planned_one(api, account) -> None:
    item = await _planned(api, account, at(0), at(30))
    r = await api.put(f"{URL}/{item['id']}", json=_body(at(10), None, emoji="house", text="Thuis"))
    assert r.status_code == 200
    assert r.json() == item | {
        "emoji": "house",
        "text": "Thuis",
        "starts_at": "2030-06-01T12:10:00Z",
        "ends_at": None,
    }


async def test_change_into_a_clash(api, account) -> None:
    await _planned(api, account, at(0), at(10))
    item = await _planned(api, account, at(20), at(30))
    r = await api.put(f"{URL}/{item['id']}", json=_body(at(5), at(30)))
    assert (r.status_code, r.json()["detail"]) == (409, service.OVERLAP_DETAIL)


async def test_bring_a_planned_one_forward_to_now(api, account, mm) -> None:
    item = await _planned(api, account, at(0), at(30))
    r = await api.put(f"{URL}/{item['id']}", json=_body(None, at(30)))
    assert r.json()["state"] == "active"
    assert mm.status is not None


async def test_retry_a_failed_one(api, account, mm) -> None:
    mm.errors = [MattermostError("x", status_code=501)]
    item = await _planned(api, account)
    assert (item["state"], item["failure_detail"]) == ("failed", service.DISABLED_DETAIL)
    r = await api.put(f"{URL}/{item['id']}", json=_body())
    assert (r.json()["state"], r.json()["failure_detail"]) == ("active", None)


async def test_change_a_running_one(api, account, mm) -> None:
    item = await _planned(api, account, None, at(0))
    start = datetime.fromisoformat(item["starts_at"])
    r = await api.put(f"{URL}/{item['id']}", json=_body(start, None, text="Langer weg"))
    assert r.status_code == 200, r.text
    assert (r.json()["state"], r.json()["starts_at"]) == ("active", item["starts_at"])
    assert mm.status == MMCustomStatus("palm_tree", "Langer weg")


async def test_change_a_running_one_without_an_answer(api, session, account, mm) -> None:
    item = await _planned(api, account, None, at(0))

    async def down() -> None:
        mm.errors = [httpx.ConnectError("boom"), httpx.ConnectError("boom")]

    mm.before_set = down
    start = datetime.fromisoformat(item["starts_at"])
    r = await api.put(f"{URL}/{item['id']}", json=_body(start, at(0), text="Langer weg"))
    assert (r.status_code, r.json()["detail"]) == (502, service.UNANSWERED_DETAIL)
    assert await _states(api) == [("Vakantie", "active")]
    # So its end still recognises what shows.
    row = (await session.execute(select(PlannedStatus))).scalar_one()
    row.ends_at = utcnow()
    await service.settle_due(session, account.id)
    assert mm.status is None


async def test_change_a_running_one_into_one_that_is_refused(api, account, mm) -> None:
    item = await _planned(api, account, None, at(0))

    async def refuse() -> None:
        mm.errors = [MattermostEmojiNotFoundError("x")]

    mm.before_set = refuse
    start = datetime.fromisoformat(item["starts_at"])
    r = await api.put(f"{URL}/{item['id']}", json=_body(start, at(0), emoji="weg"))
    assert (r.status_code, r.json()["detail"]) == (400, service.EMOJI_DETAIL)
    assert await _states(api) == [("Vakantie", "active")]


async def test_a_retry_replaced_by_one_that_is_refused(api, account, mm) -> None:
    mm.errors = [httpx.ConnectError("boom")]
    item = await _planned(api, account, None, at(0))
    mm.status = MMCustomStatus("palm_tree", "Vakantie")

    async def refuse() -> None:
        mm.errors = [MattermostEmojiNotFoundError("x")]

    mm.before_set = refuse
    r = await api.put(f"{URL}/{item['id']}", json=_body(None, at(0), emoji="weg", text=""))
    assert r.json()["state"] == "failed"
    assert mm.status is None


async def test_giving_up_a_retry_leaves_the_same_one_that_runs(api, account, mm) -> None:
    await _planned(api, account)

    async def down() -> None:
        mm.errors = [httpx.ConnectError("boom"), httpx.ConnectError("boom")]

    mm.before_set = down
    retry = await _planned(api, account, None, at(0))
    assert retry["waiting_for"] == "retry"
    assert (await api.delete(f"{URL}/{retry['id']}")).status_code == 204
    assert mm.status == MMCustomStatus("palm_tree", "Vakantie")


async def test_change_a_running_one_with_the_answer_lost(api, account, mm) -> None:
    item = await _planned(api, account, None, at(0))
    mm.lose_answers = 1
    start = datetime.fromisoformat(item["starts_at"])
    r = await api.put(f"{URL}/{item['id']}", json=_body(start, at(0), text="Langer weg"))
    assert r.status_code == 200, r.text
    assert await _states(api) == [("Langer weg", "active")]


async def test_a_running_one_that_ends_later_gets_a_fresh_try(api, session, account) -> None:
    item = await _planned(api, account, None, at(0))
    row = (await session.execute(select(PlannedStatus))).scalar_one()
    row.attempts, row.next_attempt_at = 3, at(0)
    await session.commit()
    start = datetime.fromisoformat(item["starts_at"])
    await api.put(f"{URL}/{item['id']}", json=_body(start, at(30)))
    await session.refresh(row)
    assert (row.attempts, row.next_attempt_at) == (0, None)


@pytest.mark.parametrize("dry_run", [False, True])
@pytest.mark.parametrize("change", ["cancel", "postpone"])
async def test_giving_up_a_retry_that_did_get_through(
    api, account, mm, monkeypatch, change, dry_run
) -> None:
    mm.errors = [httpx.ConnectError("boom")]
    item = await _planned(api, account, None, at(0))
    assert item["waiting_for"] == "retry"
    shown = mm.status = MMCustomStatus("palm_tree", "Vakantie")
    if dry_run:
        monkeypatch.setenv("WAGGLE_DRY_RUN", "1")
        get_settings.cache_clear()
    if change == "cancel":
        r = await api.delete(f"{URL}/{item['id']}")
    else:
        r = await api.put(f"{URL}/{item['id']}", json=_body(at(0), at(30)))
    assert r.is_success, r.text
    assert mm.status == (shown if dry_run else None)


async def test_a_running_one_replaced_by_hand_is_left_alone(api, account, mm) -> None:
    item = await _planned(api, account, None, at(0))
    mine = MMCustomStatus("rocket", "Zelf gezet")
    mm.status = mine
    start = datetime.fromisoformat(item["starts_at"])
    r = await api.put(f"{URL}/{item['id']}", json=_body(start, at(30)))
    assert (r.status_code, r.json()["detail"]) == (409, service.REPLACED_DETAIL)
    assert mm.status == mine
    assert await _states(api) == []


async def test_a_running_one_keeps_its_start(api, account) -> None:
    item = await _planned(api, account, None, at(0))
    r = await api.put(f"{URL}/{item['id']}", json=_body(at(0), at(30)))
    assert (r.status_code, r.json()["detail"]) == (409, service.STARTED_DETAIL)


async def test_a_running_one_cannot_grow_over_the_next(api, account) -> None:
    item = await _planned(api, account, None, at(0))
    await _planned(api, account, at(10), at(20))
    start = datetime.fromisoformat(item["starts_at"])
    r = await api.put(f"{URL}/{item['id']}", json=_body(start, at(15)))
    assert (r.status_code, r.json()["detail"]) == (409, service.OVERLAP_DETAIL)


async def test_change_a_running_one_without_a_token(api, session, account) -> None:
    item = await _planned(api, account, None, at(0))
    account.status = "expired"
    await session.commit()
    start = datetime.fromisoformat(item["starts_at"])
    r = await api.put(f"{URL}/{item['id']}", json=_body(start, at(30)))
    assert r.status_code == 409


@pytest.mark.parametrize(
    ("error", "code"),
    [
        (MattermostEmojiNotFoundError("x"), 400),
        (MattermostTokenInvalidError("x"), 401),
        (MattermostError("x", status_code=500), 502),
    ],
)
async def test_change_a_running_one_mattermost_refuses(api, account, mm, error, code) -> None:
    item = await _planned(api, account, None, at(0))
    mm.errors = [error]
    start = datetime.fromisoformat(item["starts_at"])
    r = await api.put(f"{URL}/{item['id']}", json=_body(start, at(30)))
    assert r.status_code == code


async def test_cancel(api, account) -> None:
    item = await _planned(api, account, at(0))
    assert (await api.delete(f"{URL}/{item['id']}")).status_code == 204
    assert (await api.delete(f"{URL}/{item['id']}")).status_code == 404


async def test_cancel_is_not_for_a_running_one(api, account) -> None:
    item = await _planned(api, account)
    r = await api.delete(f"{URL}/{item['id']}")
    assert (r.status_code, r.json()["detail"]) == (409, service.STARTED_DETAIL)


async def test_waiting(api, session, account, mm) -> None:
    mm.errors = [httpx.ConnectError("x")]
    item = await _planned(api, account, None, at(0))
    assert (item["state"], item["waiting_for"]) == ("scheduled", "retry")
    account.status = "expired"
    await session.commit()
    [item] = (await api.get(URL)).json()["items"]
    assert item["waiting_for"] == "reconnect"


async def test_a_status_set_by_hand_is_not_ours(api, account, mm) -> None:
    await _planned(api, account, None, at(0))
    mm.status = MMCustomStatus("rocket", "Zelf gezet")
    [current] = (await api.get("/api/custom-status")).json()["items"]
    assert current["status"]["text"] == "Zelf gezet"
    assert current["planned_status_id"] is None
    assert (await api.get(URL)).json()["items"] == []


async def test_a_replaced_one_stays_while_the_server_is_being_changed(api, account, mm) -> None:
    await _planned(api, account, None, at(0))
    mm.status = None
    async with session_scope() as other:
        await service.lock_account(other, account.id)
        assert (await api.get("/api/custom-status")).status_code == 200
    assert len((await api.get(URL)).json()["items"]) == 1


async def test_a_busy_server_is_not_waited_for_without_end(api, account, monkeypatch) -> None:
    item = await _planned(api, account, at(0))
    monkeypatch.setattr(service, "LOCK_TIMEOUT", "50ms")
    async with session_scope() as other:
        await service.lock_account(other, account.id)
        r = await api.delete(f"{URL}/{item['id']}")
    assert (r.status_code, r.json()["detail"]) == (409, service.BUSY_DETAIL)


async def test_another_database_error_is_not_a_busy_server(session, account, monkeypatch) -> None:
    monkeypatch.setattr(service, "LOCK_TIMEOUT", "geen tijd")
    with pytest.raises(DBAPIError):
        await service.lock_account(session, account.id)


async def test_current_status_per_server(api, session, account, mm) -> None:
    await add_account(session, account.user_id, "https://two.example.com")
    broken = await add_account(session, account.user_id, "https://three.example.com")
    broken.status = "expired"
    await session.commit()
    mm.errors = [MattermostTokenInvalidError("x"), httpx.ConnectError("x")]
    items = (await api.get("/api/custom-status")).json()["items"]
    assert sorted(i["problem"] for i in items) == ["reconnect", "reconnect", "unreachable"]
    assert [i["status"] for i in items] == [None, None, None]


async def test_clear(api, session, account, mm) -> None:
    other = await add_account(session, account.user_id, "https://two.example.com")
    await _planned(api, account, None, at(0), text="Nu")
    await _planned(api, account, at(10), text="Later")
    await _planned(api, other, None, at(0), text="Elders")
    assert (await api.delete(f"/api/custom-status/{account.id}")).status_code == 204
    assert mm.status is None
    assert sorted(await _states(api)) == [("Elders", "active"), ("Later", "scheduled")]


async def test_clear_fails(api, session, account, mm) -> None:
    mm.errors = [MattermostError("x", status_code=501)]
    r = await api.delete(f"/api/custom-status/{account.id}")
    assert (r.status_code, r.json()["detail"]) == (400, service.DISABLED_DETAIL)
    account.status = "expired"
    await session.commit()
    assert (await api.delete(f"/api/custom-status/{account.id}")).status_code == 401


async def test_dry_run_plans_but_does_not_write(api, account, mm, monkeypatch) -> None:
    later = await _planned(api, account, at(0), at(10))
    running = await _planned(api, account, None, at(0))
    calls = len(mm.set_calls)
    monkeypatch.setenv("WAGGLE_DRY_RUN", "1")
    get_settings.cache_clear()
    assert (await _create(api, account)).status_code == 503
    assert (await api.put(f"{URL}/{later['id']}", json=_body())).status_code == 503
    assert (await api.put(f"{URL}/{running['id']}", json=_body())).status_code == 503
    assert (await api.delete(f"/api/custom-status/{account.id}")).status_code == 503
    assert (await _create(api, account, at(20))).status_code == 201
    assert len(mm.set_calls) == calls


async def test_servers_too_slow_to_check_plan_nothing(
    api, session, account, mm, monkeypatch
) -> None:
    other = await add_account(session, account.user_id, "https://b.example.com")
    monkeypatch.setattr(service, "REQUEST_SECONDS", 0.05)
    assert_room = service.assert_room

    async def slow(*args, **kwargs) -> None:
        await asyncio.sleep(0.1)
        await assert_room(*args, **kwargs)

    monkeypatch.setattr(service, "assert_room", slow)
    r = await api.post(URL, json=_body(account_ids=[str(account.id), str(other.id)]))
    assert (r.status_code, r.json()["detail"]) == (409, service.SLOW_DETAIL)
    await session.rollback()
    assert (mm.set_calls, await _states(api)) == ([], [])
