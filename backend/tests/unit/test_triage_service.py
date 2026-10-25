"""Unit tests for waggle.services.triage_service.

The resolution order is the point of this file. A row means the user overrode
something, so an absent row is a different thing from a row carrying the value
the seed would have produced anyway: only the second one survives a reorganised
Mattermost sidebar.
"""

from __future__ import annotations

import uuid

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from waggle.config import get_settings
from waggle.crypto import encrypt_token
from waggle.integrations.mattermost import MMSidebarCategory
from waggle.models import ConnectedAccount, TriageRule
from waggle.models.triage_rule import TriagePriority, TriageScope
from waggle.services import triage_service
from waggle.services.unread_service import seed_priority

CHANNEL = "c" * 26
OTHER_CHANNEL = "d" * 26
TEAM = "t" * 26


async def _account(
    session: AsyncSession, user_id: uuid.UUID, *, host: str = "mm.example"
) -> ConnectedAccount:
    account = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url=f"https://{host}/api/v4",
        token_encrypted=encrypt_token("tok", get_settings().secret_key.get_secret_value()),
        meta={"user_id": "m" * 26},
        status="ok",
    )
    session.add(account)
    await session.flush()
    return account


def _resolve(rules, *, seed="feed", seed_source="default", team_id=TEAM):
    return triage_service.resolve(
        triage_service.index(rules),
        channel_id=CHANNEL,
        team_id=team_id,
        seed=seed,
        seed_source=seed_source,
    )


def _rule(scope: TriageScope, scope_id: str, priority: TriagePriority) -> TriageRule:
    return TriageRule(
        user_id=uuid.uuid4(),
        account_id=uuid.uuid4(),
        scope=scope,
        scope_id=scope_id,
        priority=priority,
    )


# ------------------------------------------------------------- resolution ----


def test_a_channel_rule_wins_from_every_other_source() -> None:
    rules = [
        _rule(TriageScope.CHANNEL, CHANNEL, TriagePriority.FEED),
        _rule(TriageScope.TEAM, TEAM, TriagePriority.TOP),
    ]

    assert _resolve(rules, seed="top", seed_source="sidebar") == ("feed", "channel_rule")


def test_a_team_rule_decides_when_the_channel_has_none() -> None:
    rules = [_rule(TriageScope.TEAM, TEAM, TriagePriority.TOP)]

    assert _resolve(rules, seed="feed", seed_source="sidebar") == ("top", "team_rule")


def test_a_rule_for_another_channel_decides_nothing() -> None:
    rules = [_rule(TriageScope.CHANNEL, OTHER_CHANNEL, TriagePriority.TOP)]

    assert _resolve(rules, seed="feed", seed_source="sidebar") == ("feed", "sidebar")


def test_a_channel_with_no_team_never_reads_a_team_rule() -> None:
    """A DM and a group channel belong to no team, so step 2 does not apply -
    and the empty team id must not match a rule stored for a real team."""
    rules = [_rule(TriageScope.TEAM, "", TriagePriority.FEED)]

    assert _resolve(rules, seed="top", seed_source="sidebar", team_id=None) == ("top", "sidebar")


def test_without_any_rule_the_sidebar_seed_decides_and_says_so() -> None:
    assert _resolve([], seed="top", seed_source="sidebar") == ("top", "sidebar")


def test_a_channel_in_no_category_at_all_falls_through_to_feed() -> None:
    assert _resolve([], seed="feed", seed_source="default") == ("feed", "default")


def test_an_absent_row_is_not_the_same_as_a_row_that_agrees_with_the_seed() -> None:
    """Both read `feed` today. Unmute the category in Mattermost and only the
    un-overridden one follows."""

    def _category(*, muted: bool) -> MMSidebarCategory:
        return MMSidebarCategory(
            id="f" * 26,
            type="favorites",
            display_name="Favorieten",
            muted=muted,
            channel_ids=(CHANNEL,),
        )

    overridden = [_rule(TriageScope.CHANNEL, CHANNEL, TriagePriority.FEED)]

    before_seed = seed_priority([_category(muted=True)], CHANNEL, muted=False)
    assert _resolve([], seed=before_seed, seed_source="sidebar") == ("feed", "sidebar")
    assert _resolve(overridden, seed=before_seed, seed_source="sidebar") == (
        "feed",
        "channel_rule",
    )

    after_seed = seed_priority([_category(muted=False)], CHANNEL, muted=False)
    assert _resolve([], seed=after_seed, seed_source="sidebar") == ("top", "sidebar")
    # The override does not move with the sidebar. That asymmetry is the feature.
    assert _resolve(overridden, seed=after_seed, seed_source="sidebar") == (
        "feed",
        "channel_rule",
    )


# ------------------------------------------------------------------ writes ----


async def test_set_rule_inserts_then_updates_the_same_row(
    session: AsyncSession, user_id: uuid.UUID
) -> None:
    account = await _account(session, user_id)

    first = await triage_service.set_rule(
        session,
        user_id,
        account.id,
        scope=TriageScope.CHANNEL,
        scope_id=CHANNEL,
        priority=TriagePriority.TOP,
    )
    second = await triage_service.set_rule(
        session,
        user_id,
        account.id,
        scope=TriageScope.CHANNEL,
        scope_id=CHANNEL,
        priority=TriagePriority.FEED,
    )

    assert first.id == second.id
    assert second.priority == TriagePriority.FEED
    rules = await triage_service.list_rules(session, user_id, account.id)
    assert len(rules) == 1


async def test_clearing_an_override_returns_the_channel_to_the_seed(
    session: AsyncSession, user_id: uuid.UUID
) -> None:
    """The user reorganised their Mattermost sidebar and wants it to decide
    again: clearing must hand control back, not freeze today's answer."""
    account = await _account(session, user_id)
    await triage_service.set_rule(
        session,
        user_id,
        account.id,
        scope=TriageScope.CHANNEL,
        scope_id=CHANNEL,
        priority=TriagePriority.FEED,
    )

    rules = await triage_service.list_rules(session, user_id, account.id)
    assert _resolve(rules, seed="top", seed_source="sidebar") == ("feed", "channel_rule")

    cleared = await triage_service.clear_rule(
        session, user_id, account.id, scope=TriageScope.CHANNEL, scope_id=CHANNEL
    )

    assert cleared is True
    rules = await triage_service.list_rules(session, user_id, account.id)
    assert rules == []
    assert _resolve(rules, seed="top", seed_source="sidebar") == ("top", "sidebar")


async def test_clearing_a_rule_that_is_not_there_reports_nothing_removed(
    session: AsyncSession, user_id: uuid.UUID
) -> None:
    account = await _account(session, user_id)

    cleared = await triage_service.clear_rule(
        session, user_id, account.id, scope=TriageScope.CHANNEL, scope_id=CHANNEL
    )

    assert cleared is False


async def test_rules_are_scoped_to_one_account(session: AsyncSession, user_id: uuid.UUID) -> None:
    """A 26-character Mattermost id is not unique across servers, so the same
    channel id on a second account must not inherit the first one's rule."""
    one = await _account(session, user_id)
    two = await _account(session, user_id, host="mm2.example")
    await triage_service.set_rule(
        session,
        user_id,
        one.id,
        scope=TriageScope.CHANNEL,
        scope_id=CHANNEL,
        priority=TriagePriority.TOP,
    )

    assert await triage_service.list_rules(session, user_id, two.id) == []


@pytest.mark.parametrize("scope", [TriageScope.CHANNEL, TriageScope.TEAM])
async def test_both_scopes_are_storable(
    session: AsyncSession, user_id: uuid.UUID, scope: TriageScope
) -> None:
    """The team scope has no UI yet; the schema carries it, so a rule written
    against it must round-trip through the CHECK constraint."""
    account = await _account(session, user_id)

    rule = await triage_service.set_rule(
        session,
        user_id,
        account.id,
        scope=scope,
        scope_id=CHANNEL,
        priority=TriagePriority.TOP,
    )
    await session.flush()

    assert rule.scope == scope
