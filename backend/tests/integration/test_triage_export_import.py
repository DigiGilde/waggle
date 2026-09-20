"""Triage rules travel in the export bundle.

They are user-authored preference, like a card's track: an export that leaves
them behind restores a Postvak sorted the way Mattermost sorts it, silently
undoing every correction the user made. The bundle carries no accounts, so an
imported rule attaches to the single connected Mattermost server, exactly as
an imported card does.
"""

from __future__ import annotations

import json
import uuid

from sqlalchemy import select

from waggle.config import get_settings
from waggle.crypto import encrypt_token
from waggle.models import ConnectedAccount, SettingsRow, TriageRule
from waggle.models.triage_rule import TriagePriority, TriageScope
from waggle.services import import_service, triage_service
from waggle.services.export_service import build_export_bundle

CHANNEL = "c" * 26
OTHER_CHANNEL = "d" * 26


async def _account(session, user_id, *, host: str = "mm.example") -> ConnectedAccount:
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


async def _bundle_body(session, user_id, *, mode: str = "merge") -> bytes:
    bundle = await build_export_bundle(session, user_id)
    return json.dumps({"mode": mode, "bundle": json.loads(bundle.model_dump_json())}).encode()


async def _rules(session, user_id) -> list[TriageRule]:
    return list(
        (await session.execute(select(TriageRule).where(TriageRule.user_id == user_id)))
        .scalars()
        .all()
    )


async def test_the_bundle_carries_the_rules_the_user_authored(session, user_id) -> None:
    session.add(SettingsRow(user_id=user_id))
    account = await _account(session, user_id)
    await triage_service.set_rule(
        session,
        user_id,
        account.id,
        scope=TriageScope.CHANNEL,
        scope_id=CHANNEL,
        priority=TriagePriority.FEED,
    )
    await session.commit()

    bundle = await build_export_bundle(session, user_id)

    assert [(r.scope, r.scope_id, r.priority) for r in bundle.data.triage_rules] == [
        (TriageScope.CHANNEL, CHANNEL, TriagePriority.FEED)
    ]


async def test_a_bundle_from_before_this_release_still_imports(session, user_id) -> None:
    """The field is optional, so an older export parses rather than 400s."""
    session.add(SettingsRow(user_id=user_id))
    await session.commit()
    body = json.loads(await _bundle_body(session, user_id))
    del body["bundle"]["data"]["triage_rules"]

    result = await import_service.perform_import(
        session, json.dumps(body).encode(), user_id=user_id, dry_run=False
    )

    assert result.dry_run is False
    assert await _rules(session, user_id) == []


async def test_an_imported_rule_attaches_to_the_one_connected_server(session, user_id) -> None:
    session.add(SettingsRow(user_id=user_id))
    source = await _account(session, user_id)
    await triage_service.set_rule(
        session,
        user_id,
        source.id,
        scope=TriageScope.CHANNEL,
        scope_id=CHANNEL,
        priority=TriagePriority.TOP,
    )
    await session.commit()
    body = await _bundle_body(session, user_id)
    # A fresh instance: same user, no rules, one connected server.
    await session.execute(TriageRule.__table__.delete())
    await session.commit()

    await import_service.perform_import(session, body, user_id=user_id, dry_run=False)

    rules = await _rules(session, user_id)
    assert [(r.account_id, r.scope_id, r.priority) for r in rules] == [
        (source.id, CHANNEL, TriagePriority.TOP)
    ]


async def test_importing_the_same_bundle_twice_adds_nothing(session, user_id) -> None:
    """`unique (account_id, scope, scope_id)`: a second import must not try to
    write a second rule for the same channel."""
    session.add(SettingsRow(user_id=user_id))
    account = await _account(session, user_id)
    await triage_service.set_rule(
        session,
        user_id,
        account.id,
        scope=TriageScope.CHANNEL,
        scope_id=CHANNEL,
        priority=TriagePriority.TOP,
    )
    await session.commit()
    body = await _bundle_body(session, user_id)

    await import_service.perform_import(session, body, user_id=user_id, dry_run=False)
    await import_service.perform_import(session, body, user_id=user_id, dry_run=False)

    assert len(await _rules(session, user_id)) == 1


async def test_with_two_servers_connected_an_imported_rule_is_dropped(session, user_id) -> None:
    """A 26-character channel id names a different channel on each server, so
    guessing which one it meant would move the wrong channel."""
    session.add(SettingsRow(user_id=user_id))
    account = await _account(session, user_id)
    await triage_service.set_rule(
        session,
        user_id,
        account.id,
        scope=TriageScope.CHANNEL,
        scope_id=CHANNEL,
        priority=TriagePriority.TOP,
    )
    await session.commit()
    body = await _bundle_body(session, user_id)
    await session.execute(TriageRule.__table__.delete())
    await _account(session, user_id, host="mm2.example")
    await session.commit()

    await import_service.perform_import(session, body, user_id=user_id, dry_run=False)

    assert await _rules(session, user_id) == []


async def test_replace_mode_drops_the_rules_that_were_there(session, user_id) -> None:
    session.add(SettingsRow(user_id=user_id))
    account = await _account(session, user_id)
    await triage_service.set_rule(
        session,
        user_id,
        account.id,
        scope=TriageScope.CHANNEL,
        scope_id=CHANNEL,
        priority=TriagePriority.TOP,
    )
    await session.commit()
    body = await _bundle_body(session, user_id, mode="replace")
    await triage_service.set_rule(
        session,
        user_id,
        account.id,
        scope=TriageScope.CHANNEL,
        scope_id=OTHER_CHANNEL,
        priority=TriagePriority.FEED,
    )
    await session.commit()

    await import_service.perform_import(session, body, user_id=user_id, dry_run=False)

    rules = await _rules(session, user_id)
    assert [r.scope_id for r in rules] == [CHANNEL]
    assert isinstance(rules[0].id, uuid.UUID)
