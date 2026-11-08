"""Triage overrides: where the user put a channel, against where it lands by
itself.

By itself a channel lands in the Postvak; only a channel or category the user
muted in Mattermost seeds Meelezen. A `hidden` rule keeps a channel off both
pages, except for a mention. A `triage_rule` row is the user disagreeing with
that, and only where they said so: resolution reads a channel rule, then a team
rule, then the seed. Because the absence of a row is what lets Mattermost keep
deciding, a rule is never written to record agreement.
"""

from __future__ import annotations

import uuid
from typing import Literal, NamedTuple, cast

from sqlalchemy import CursorResult, delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from ..models import TriageRule
from ..models.base import utcnow
from ..models.triage_rule import TriagePriority, TriageScope

PriorityValue = Literal["top", "feed", "hidden"]
# Where the effective priority came from, so the UI can say whether a row sits
# where the user put it or where Mattermost's sidebar put it.
PrioritySource = Literal["channel_rule", "team_rule", "muted", "sidebar", "default"]

RuleIndex = dict[tuple[str, str], TriageRule]


class Effective(NamedTuple):
    priority: PriorityValue
    source: PrioritySource


async def list_rules(
    session: AsyncSession, user_id: uuid.UUID, account_id: uuid.UUID
) -> list[TriageRule]:
    q = (
        select(TriageRule)
        .where(TriageRule.user_id == user_id, TriageRule.account_id == account_id)
        .order_by(TriageRule.created_at, TriageRule.id)
    )
    return list((await session.execute(q)).scalars().all())


def index(rules: list[TriageRule]) -> RuleIndex:
    return {(str(r.scope), r.scope_id): r for r in rules}


def resolve(
    rules: RuleIndex,
    *,
    channel_id: str,
    team_id: str | None,
    seed: PriorityValue,
    seed_source: Literal["muted", "sidebar", "default"],
) -> Effective:
    """The effective priority of one channel, and where it came from."""
    channel_rule = rules.get((TriageScope.CHANNEL.value, channel_id))
    if channel_rule is not None:
        return Effective(channel_rule.priority.value, "channel_rule")
    # A DM or group channel has no team, and an empty id must not match a rule
    # stored against a real one.
    if team_id:
        team_rule = rules.get((TriageScope.TEAM.value, team_id))
        if team_rule is not None:
            return Effective(team_rule.priority.value, "team_rule")
    return Effective(seed, seed_source)


async def set_rule(
    session: AsyncSession,
    user_id: uuid.UUID,
    account_id: uuid.UUID,
    *,
    scope: TriageScope,
    scope_id: str,
    priority: TriagePriority,
) -> TriageRule:
    """Store the override, replacing the one already there for this scope."""
    # An upsert: a double click sends two requests that both find no row.
    await session.execute(
        insert(TriageRule)
        .values(
            user_id=user_id,
            account_id=account_id,
            scope=scope,
            scope_id=scope_id,
            priority=priority,
        )
        .on_conflict_do_update(
            index_elements=[TriageRule.account_id, TriageRule.scope, TriageRule.scope_id],
            set_={"priority": priority, "updated_at": utcnow()},
        )
    )
    q = select(TriageRule).where(
        TriageRule.user_id == user_id,
        TriageRule.account_id == account_id,
        TriageRule.scope == scope,
        TriageRule.scope_id == scope_id,
    )
    # populate_existing: the row may already sit in this session with the old value.
    return (await session.execute(q.execution_options(populate_existing=True))).scalar_one()


async def clear_rule(
    session: AsyncSession,
    user_id: uuid.UUID,
    account_id: uuid.UUID,
    *,
    scope: TriageScope,
    scope_id: str,
) -> bool:
    """Hand this channel back to the Mattermost sidebar. True when a rule went."""
    # session.execute() is typed Result[Any]; a DELETE returns a CursorResult.
    result = cast(
        CursorResult,
        await session.execute(
            delete(TriageRule).where(
                TriageRule.user_id == user_id,
                TriageRule.account_id == account_id,
                TriageRule.scope == scope,
                TriageRule.scope_id == scope_id,
            )
        ),
    )
    return bool(result.rowcount)
