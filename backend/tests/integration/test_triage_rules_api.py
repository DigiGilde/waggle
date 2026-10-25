"""Integration tests for the triage overrides on /api/mm/unread.

The listing derives Aandacht and Meelezen from the Mattermost sidebar. These
endpoints are how a user disagrees with that, and how they hand the decision
back. The row must say which of the two it is, or the page cannot explain
itself.
"""

from __future__ import annotations

import uuid
from dataclasses import replace

import pytest

from waggle.models.triage_rule import TriagePriority, TriageScope

from .test_mm_unread_api import (
    C_GROUP,
    C_NOMEMBER,
    C_OPEN,
    C_ORPHAN,
    TEAM,
    FakeMM,
    _seed_account,
)


@pytest.fixture(autouse=True)
def _clear_target_cache(user_id):
    """Teams and sidebar categories are cached for 300s per account, which
    outlives a request by design and so also a test."""
    from waggle.services import mm_targets_service

    mm_targets_service.invalidate(user_id)
    yield
    mm_targets_service.invalidate(user_id)


@pytest.fixture
def mm(monkeypatch) -> FakeMM:
    fake = FakeMM()
    fake.install(monkeypatch)
    return fake


async def _rows(client, account_id) -> dict:
    r = await client.get(f"/api/mm/unread?account_id={account_id}")
    assert r.status_code == 200, r.text
    return {row["channel_id"]: row for row in r.json()["items"]}


async def test_the_listing_reports_the_sidebar_seed_until_it_is_overridden(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    rows = await _rows(logged_in_client, acct.id)
    assert rows[C_OPEN]["priority"] == "top"
    assert rows[C_OPEN]["priority_source"] == "sidebar"

    r = await logged_in_client.put(
        "/api/mm/unread/triage",
        json={
            "account_id": str(acct.id),
            "scope": "channel",
            "scope_id": C_OPEN,
            "priority": "feed",
        },
    )

    assert r.status_code == 200, r.text
    assert r.json() == {
        "account_id": str(acct.id),
        "scope": "channel",
        "scope_id": C_OPEN,
        "priority": "feed",
    }
    rows = await _rows(logged_in_client, acct.id)
    assert rows[C_OPEN]["priority"] == "feed"
    assert rows[C_OPEN]["priority_source"] == "channel_rule"


async def test_setting_the_same_override_twice_keeps_one_rule(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    body = {
        "account_id": str(acct.id),
        "scope": "channel",
        "scope_id": C_OPEN,
        "priority": "feed",
    }

    assert (await logged_in_client.put("/api/mm/unread/triage", json=body)).status_code == 200
    assert (
        await logged_in_client.put("/api/mm/unread/triage", json={**body, "priority": "top"})
    ).status_code == 200

    rows = await _rows(logged_in_client, acct.id)
    assert rows[C_OPEN]["priority"] == "top"
    assert rows[C_OPEN]["priority_source"] == "channel_rule"


async def test_clearing_an_override_hands_the_channel_back_to_the_sidebar(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    await logged_in_client.put(
        "/api/mm/unread/triage",
        json={
            "account_id": str(acct.id),
            "scope": "channel",
            "scope_id": C_OPEN,
            "priority": "feed",
        },
    )

    r = await logged_in_client.request(
        "DELETE",
        "/api/mm/unread/triage",
        params={"account_id": str(acct.id), "scope": "channel", "scope_id": C_OPEN},
    )

    assert r.status_code == 200, r.text
    assert r.json() == {"cleared": True}
    rows = await _rows(logged_in_client, acct.id)
    assert rows[C_OPEN]["priority"] == "top"
    assert rows[C_OPEN]["priority_source"] == "sidebar"


async def test_clearing_what_was_never_overridden_says_nothing_was_removed(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.request(
        "DELETE",
        "/api/mm/unread/triage",
        params={"account_id": str(acct.id), "scope": "channel", "scope_id": C_OPEN},
    )

    assert r.status_code == 200, r.text
    assert r.json() == {"cleared": False}


async def test_a_team_rule_moves_a_channel_the_sidebar_placed_elsewhere(
    logged_in_client, session, user_id, mm
):
    """Nothing writes team rules yet, but resolution must already read them:
    the channel rule is absent, so the team rule decides over the seed."""
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.put(
        "/api/mm/unread/triage",
        json={
            "account_id": str(acct.id),
            "scope": "team",
            "scope_id": TEAM,
            "priority": "feed",
        },
    )

    assert r.status_code == 200, r.text
    rows = await _rows(logged_in_client, acct.id)
    assert rows[C_OPEN]["priority"] == "feed"
    assert rows[C_OPEN]["priority_source"] == "team_rule"
    # A DM belongs to no team, so a team rule must not reach it.
    dm = next(row for row in rows.values() if row["channel_type"] == "D")
    assert dm["priority_source"] == "default"


async def test_a_channel_rule_beats_the_team_rule(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)
    for scope, scope_id, priority in (
        ("team", TEAM, "feed"),
        ("channel", C_OPEN, "top"),
    ):
        r = await logged_in_client.put(
            "/api/mm/unread/triage",
            json={
                "account_id": str(acct.id),
                "scope": scope,
                "scope_id": scope_id,
                "priority": priority,
            },
        )
        assert r.status_code == 200, r.text

    rows = await _rows(logged_in_client, acct.id)
    assert rows[C_OPEN]["priority"] == "top"
    assert rows[C_OPEN]["priority_source"] == "channel_rule"


async def test_a_channel_you_are_not_in_is_refused_before_any_lookup(
    logged_in_client, session, user_id, mm
):
    """An untrusted channel id, so the membership list decides first and
    nothing else is asked - the channel/team name cache is not keyed per
    tenant, so even a discarded lookup leaks a name."""
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.put(
        "/api/mm/unread/triage",
        json={
            "account_id": str(acct.id),
            "scope": "channel",
            "scope_id": C_NOMEMBER,
            "priority": "top",
        },
    )

    assert r.status_code == 404, r.text
    assert [c[0] for c in mm.calls] == ["list_my_channel_memberships"]


async def test_a_team_you_are_not_in_is_refused(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.put(
        "/api/mm/unread/triage",
        json={
            "account_id": str(acct.id),
            "scope": "team",
            "scope_id": "z" * 26,
            "priority": "top",
        },
    )

    assert r.status_code == 404, r.text
    assert [c[0] for c in mm.calls] == ["list_my_teams"]


async def test_an_account_that_is_not_yours_writes_nothing(
    logged_in_client, session, user_id, mm, oidc_user
):
    acct = await _seed_account(session, user_id, owner_id=oidc_user.id)

    r = await logged_in_client.put(
        "/api/mm/unread/triage",
        json={
            "account_id": str(acct.id),
            "scope": "channel",
            "scope_id": C_OPEN,
            "priority": "feed",
        },
    )

    assert r.status_code == 404, r.text
    assert mm.calls == []


async def test_an_id_that_is_not_a_mattermost_id_is_refused(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.put(
        "/api/mm/unread/triage",
        json={
            "account_id": str(acct.id),
            "scope": "channel",
            "scope_id": "kort",
            "priority": "feed",
        },
    )

    assert r.status_code == 422, r.text
    assert mm.calls == []


async def test_the_rule_goes_with_the_account_it_belongs_to(logged_in_client, session, user_id, mm):
    """ondelete=CASCADE on account_id: unlinking a server must not leave rules
    behind that a later account could inherit by id."""
    from sqlalchemy import delete, func, select

    from waggle.models import ConnectedAccount, TriageRule

    acct = await _seed_account(session, user_id)
    await logged_in_client.put(
        "/api/mm/unread/triage",
        json={
            "account_id": str(acct.id),
            "scope": "channel",
            "scope_id": C_OPEN,
            "priority": "feed",
        },
    )

    await session.execute(delete(ConnectedAccount).where(ConnectedAccount.id == acct.id))
    await session.commit()

    remaining = (await session.execute(select(func.count()).select_from(TriageRule))).scalar_one()
    assert remaining == 0


def test_the_enums_carry_exactly_the_values_the_spec_names():
    assert [s.value for s in TriageScope] == ["team", "channel"]
    assert [p.value for p in TriagePriority] == ["top", "feed", "hidden"]


async def _put(client, account_id, channel_id: str, priority: str) -> None:
    r = await client.put(
        "/api/mm/unread/triage",
        json={
            "account_id": str(account_id),
            "scope": "channel",
            "scope_id": channel_id,
            "priority": priority,
        },
    )
    assert r.status_code == 200, r.text


async def test_a_rule_outranks_a_mute(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)
    mm.memberships = [replace(m, muted=True) for m in mm.memberships]

    assert (await _rows(logged_in_client, acct.id))[C_OPEN]["priority_source"] == "muted"

    await _put(logged_in_client, acct.id, C_OPEN, "top")

    row = (await _rows(logged_in_client, acct.id))[C_OPEN]
    assert row["priority"] == "top"
    assert row["priority_source"] == "channel_rule"


async def test_a_hidden_channel_without_a_mention_gets_no_row(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    await _put(logged_in_client, acct.id, C_GROUP, "hidden")
    mm.calls.clear()

    rows = await _rows(logged_in_client, acct.id)

    assert C_GROUP not in rows
    # Not named either: nobody sees the row the name would go on.
    assert not any(C_GROUP in repr(call) for call in mm.calls)


async def test_a_hidden_channel_keeps_its_row_for_a_mention(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)
    await _put(logged_in_client, acct.id, C_OPEN, "hidden")

    row = (await _rows(logged_in_client, acct.id))[C_OPEN]

    assert row["priority"] == "hidden"
    assert row["mention_count"] > 0


async def test_listing_rules_names_the_channels_and_filters_by_priority(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    await _put(logged_in_client, acct.id, C_OPEN, "hidden")
    await _put(logged_in_client, acct.id, C_GROUP, "feed")
    # A membership without a channel row: left, or archived.
    await _put(logged_in_client, acct.id, C_ORPHAN, "hidden")

    r = await logged_in_client.get(f"/api/mm/unread/triage?account_id={acct.id}&priority=hidden")

    assert r.status_code == 200, r.text
    items = {i["channel_id"]: i for i in r.json()["items"]}
    assert set(items) == {C_OPEN, C_ORPHAN}
    assert items[C_OPEN] == {
        "channel_id": C_OPEN,
        "priority": "hidden",
        "display_name": "ontwikkeling",
        "channel_type": "O",
        "team_display_name": "Rijksoverheid",
    }
    assert items[C_ORPHAN]["display_name"] is None
    assert items[C_ORPHAN]["team_display_name"] is None

    r = await logged_in_client.get(f"/api/mm/unread/triage?account_id={acct.id}")
    assert {i["channel_id"] for i in r.json()["items"]} == {C_OPEN, C_GROUP, C_ORPHAN}


async def test_listing_no_rules_asks_mattermost_nothing(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.get(f"/api/mm/unread/triage?account_id={acct.id}&priority=hidden")

    assert r.status_code == 200, r.text
    assert r.json() == {"items": []}
    assert mm.calls == []


async def test_listing_rules_rejects_a_foreign_account(logged_in_client, session, user_id, mm):
    r = await logged_in_client.get(f"/api/mm/unread/triage?account_id={uuid.uuid4()}")

    assert r.status_code == 404
