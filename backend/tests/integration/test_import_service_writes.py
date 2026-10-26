"""Integration tests for import_service phase 2 (atomic write)."""

import json
import uuid
from datetime import UTC, datetime, timedelta
from unittest.mock import patch

import pytest
from sqlalchemy import select

from waggle.models import AuditEvent, Card, OutgoingPost, SettingsRow
from waggle.models.outgoing_post import CancellationReason, OutgoingDestination
from waggle.schemas.portable_data import (
    BundleData,
    CardRecord,
    OutgoingPostRecord,
    PlainBundle,
    SettingsRecord,
)
from waggle.services.import_service import perform_import

# Identifiers are UUIDs, but these tests seed a row, reference it from a bundle
# and then assert on it - so the same label has to keep resolving to the same id.
_ID_NAMESPACE = uuid.UUID("00000000-0000-0000-0000-000000000042")


def _uid(label: str) -> uuid.UUID:
    return uuid.uuid5(_ID_NAMESPACE, label)


def _bundle(
    cards: list[dict] | None = None,
    theme: str = "dark",
    outgoing_posts: list[dict] | None = None,
    shortcuts_enabled: bool = True,
    group_unread_by_team: bool = False,
    spellcheck_enabled: bool = True,
) -> PlainBundle:
    return PlainBundle(
        format_version=1,
        exported_at=datetime.now(UTC),
        data=BundleData(
            cards=[CardRecord.model_validate(c) for c in (cards or [])],
            settings=SettingsRecord(
                sync_interval_seconds=600,
                theme=theme,
                open_links_in_desktop_app=False,
                shortcuts_enabled=shortcuts_enabled,
                group_unread_by_team=group_unread_by_team,
                spellcheck_enabled=spellcheck_enabled,
            ),
            outgoing_posts=[OutgoingPostRecord.model_validate(p) for p in (outgoing_posts or [])],
        ),
    )


def _card_dict(**overrides):
    base = {
        "id": _uid("uuid-x"),
        "source": "mattermost",
        "source_id": "post-x",
        "track": "todo",
        "position": 100,
        "source_data": {},
        "notes": "",
        "created_at": datetime.now(UTC),
        "updated_at": datetime.now(UTC),
    }
    base.update(overrides)
    return base


def _post_dict(**overrides):
    now = datetime.now(UTC)
    base = {
        "id": _uid("post-uuid-x"),
        "card_id": _uid("uuid-x"),
        "state": "draft",
        "content": "hello",
        "created_at": now,
        "updated_at": now,
    }
    base.update(overrides)
    return base


async def test_dry_run_writes_nothing(session, user_id) -> None:
    session.add(SettingsRow(user_id=user_id))
    await session.commit()

    body = json.dumps(
        {
            "mode": "merge",
            "bundle": json.loads(_bundle(cards=[_card_dict(source_id="post-1")]).model_dump_json()),
        }
    ).encode()

    await perform_import(session, body, user_id=user_id, dry_run=True)

    cards = (await session.execute(select(Card))).scalars().all()
    audits = (await session.execute(select(AuditEvent))).scalars().all()
    assert cards == []
    assert audits == []


async def test_real_run_merge_inserts_new_cards(session, user_id) -> None:
    session.add(SettingsRow(user_id=user_id))
    await session.commit()

    body = json.dumps(
        {
            "mode": "merge",
            "bundle": json.loads(
                _bundle(
                    cards=[
                        _card_dict(id=_uid("card-a"), source_id="post-1"),
                        _card_dict(id=_uid("card-b"), source_id="post-2"),
                    ]
                ).model_dump_json()
            ),
        }
    ).encode()

    result = await perform_import(session, body, user_id=user_id, dry_run=False)

    assert result.dry_run is False
    cards = (await session.execute(select(Card))).scalars().all()
    assert len(cards) == 2
    audits = (await session.execute(select(AuditEvent))).scalars().all()
    assert len(audits) == 1
    assert audits[0].event_type == "data_import_merge"


async def test_real_run_merge_skips_existing(session, user_id) -> None:
    session.add(SettingsRow(user_id=user_id))
    now = datetime.now(UTC)
    session.add(
        Card(
            user_id=user_id,
            source="mattermost",
            source_id="post-1",
            track="todo",
            completed_at=now,
            position=100,
            notes="kept",
            created_at=now,
            updated_at=now,
        )
    )
    await session.commit()

    body = json.dumps(
        {
            "mode": "merge",
            "bundle": json.loads(
                _bundle(
                    cards=[
                        _card_dict(id=_uid("card-a"), source_id="post-1", notes="overwrite"),
                        _card_dict(id=_uid("card-b"), source_id="post-2"),
                    ]
                ).model_dump_json()
            ),
        }
    ).encode()

    await perform_import(session, body, user_id=user_id, dry_run=False)

    cards = (await session.execute(select(Card).order_by(Card.source_id))).scalars().all()
    assert len(cards) == 2
    by_source = {c.source_id: c for c in cards}
    # Existing card kept its data.
    assert by_source["post-1"].notes == "kept"
    # New card inserted.
    assert by_source["post-2"].notes == ""


async def test_real_run_replace_deletes_existing(session, user_id) -> None:
    session.add(SettingsRow(user_id=user_id))
    now = datetime.now(UTC)
    session.add(
        Card(
            user_id=user_id,
            source="mattermost",
            source_id="old-1",
            track="todo",
            completed_at=now,
            position=100,
            created_at=now,
            updated_at=now,
        )
    )
    await session.commit()

    body = json.dumps(
        {
            "mode": "replace",
            "bundle": json.loads(_bundle(cards=[_card_dict(source_id="new-1")]).model_dump_json()),
        }
    ).encode()

    result = await perform_import(session, body, user_id=user_id, dry_run=False)

    cards = (await session.execute(select(Card))).scalars().all()
    assert len(cards) == 1
    assert cards[0].source_id == "new-1"
    assert result.replaced_existing.cards == 1
    audits = (await session.execute(select(AuditEvent))).scalars().all()
    assert audits[0].event_type == "data_import_replace"


async def test_apply_settings_filters_to_listed_keys(session, user_id) -> None:
    session.add(
        SettingsRow(
            user_id=user_id,
            sync_interval_seconds=300,
            theme="system",
            open_links_in_desktop_app=True,
        )
    )
    await session.commit()

    body = json.dumps(
        {
            "mode": "merge",
            "bundle": json.loads(_bundle(theme="dark").model_dump_json()),
            "apply_settings": ["theme"],
        }
    ).encode()

    await perform_import(session, body, user_id=user_id, dry_run=False)

    settings = (await session.execute(select(SettingsRow))).scalar_one()
    assert settings.theme == "dark"  # applied
    assert settings.sync_interval_seconds == 300  # NOT applied
    assert settings.open_links_in_desktop_app is True  # NOT applied


async def test_apply_settings_filters_to_shortcuts_enabled(session, user_id) -> None:
    session.add(SettingsRow(user_id=user_id, theme="system", shortcuts_enabled=True))
    await session.commit()

    body = json.dumps(
        {
            "mode": "merge",
            "bundle": json.loads(_bundle(theme="dark", shortcuts_enabled=False).model_dump_json()),
            "apply_settings": ["shortcuts_enabled"],
        }
    ).encode()

    await perform_import(session, body, user_id=user_id, dry_run=False)

    settings = (await session.execute(select(SettingsRow))).scalar_one()
    assert settings.shortcuts_enabled is False  # applied
    assert settings.theme == "system"  # NOT applied


async def test_apply_settings_filters_to_group_unread_by_team(session, user_id) -> None:
    session.add(SettingsRow(user_id=user_id, theme="system"))
    await session.commit()

    bundle = json.loads(_bundle(theme="dark", group_unread_by_team=True).model_dump_json())
    dry = await perform_import(
        session,
        json.dumps({"mode": "merge", "bundle": bundle}).encode(),
        user_id=user_id,
        dry_run=True,
    )
    assert "group_unread_by_team" in {d.key for d in dry.settings_diff}

    body = json.dumps(
        {"mode": "merge", "bundle": bundle, "apply_settings": ["group_unread_by_team"]}
    ).encode()
    await perform_import(session, body, user_id=user_id, dry_run=False)

    settings = (await session.execute(select(SettingsRow))).scalar_one()
    assert settings.group_unread_by_team is True  # applied
    assert settings.theme == "system"  # NOT applied


async def test_apply_settings_filters_to_spellcheck_enabled(session, user_id) -> None:
    session.add(SettingsRow(user_id=user_id, theme="system"))
    await session.commit()

    bundle = json.loads(_bundle(theme="dark", spellcheck_enabled=False).model_dump_json())
    dry = await perform_import(
        session,
        json.dumps({"mode": "merge", "bundle": bundle}).encode(),
        user_id=user_id,
        dry_run=True,
    )
    assert "spellcheck_enabled" in {d.key for d in dry.settings_diff}

    body = json.dumps(
        {"mode": "merge", "bundle": bundle, "apply_settings": ["spellcheck_enabled"]}
    ).encode()
    await perform_import(session, body, user_id=user_id, dry_run=False)

    settings = (await session.execute(select(SettingsRow))).scalar_one()
    assert settings.spellcheck_enabled is False  # applied
    assert settings.theme == "system"  # NOT applied


async def test_apply_settings_empty_keeps_current(session, user_id) -> None:
    session.add(
        SettingsRow(
            user_id=user_id,
            sync_interval_seconds=300,
            theme="system",
            open_links_in_desktop_app=True,
        )
    )
    await session.commit()

    body = json.dumps(
        {
            "mode": "merge",
            "bundle": json.loads(_bundle(theme="dark").model_dump_json()),
            "apply_settings": [],
        }
    ).encode()

    await perform_import(session, body, user_id=user_id, dry_run=False)

    settings = (await session.execute(select(SettingsRow))).scalar_one()
    assert settings.theme == "system"
    assert settings.sync_interval_seconds == 300


async def test_replace_resets_settings_to_bundle_full_values(session, user_id) -> None:
    """In replace mode, all settings ARE overwritten with bundle values."""
    session.add(
        SettingsRow(
            user_id=user_id,
            sync_interval_seconds=300,
            theme="system",
            open_links_in_desktop_app=True,
        )
    )
    await session.commit()

    body = json.dumps(
        {
            "mode": "replace",
            "bundle": json.loads(
                _bundle(
                    theme="dark",
                    shortcuts_enabled=False,
                    group_unread_by_team=True,
                    spellcheck_enabled=False,
                ).model_dump_json()
            ),
        }
    ).encode()

    await perform_import(session, body, user_id=user_id, dry_run=False)

    settings = (await session.execute(select(SettingsRow))).scalar_one()
    assert settings.theme == "dark"
    assert settings.sync_interval_seconds == 600
    assert settings.open_links_in_desktop_app is False
    assert settings.shortcuts_enabled is False
    assert settings.group_unread_by_team is True
    assert settings.spellcheck_enabled is False


async def test_shortcuts_enabled_round_trips_through_export_and_import(session, user_id) -> None:
    """A user who switched shortcuts off keeps that on import elsewhere."""
    from waggle.models import User
    from waggle.models.base import utcnow
    from waggle.services.export_service import build_export_bundle

    session.add(
        SettingsRow(
            user_id=user_id,
            shortcuts_enabled=False,
            group_unread_by_team=True,
            spellcheck_enabled=False,
        )
    )
    await session.commit()

    bundle = await build_export_bundle(session, user_id)
    assert bundle.data.settings.shortcuts_enabled is False
    assert bundle.data.settings.group_unread_by_team is True
    assert bundle.data.settings.spellcheck_enabled is False

    # A different user, standing in for "elsewhere": import must not depend on
    # any state left over from the exporting user.
    other = User(
        oidc_sub="other-test",
        email="other@example.com",
        terms_accepted_at=utcnow(),
        terms_version=1,
    )
    session.add(other)
    await session.flush()
    session.add(SettingsRow(user_id=other.id))
    await session.commit()

    body = json.dumps({"mode": "replace", "bundle": json.loads(bundle.model_dump_json())}).encode()
    await perform_import(session, body, user_id=other.id, dry_run=False)

    settings = (
        await session.execute(select(SettingsRow).where(SettingsRow.user_id == other.id))
    ).scalar_one()
    assert settings.shortcuts_enabled is False


async def test_bundle_without_shortcuts_enabled_key_imports_to_default(session, user_id) -> None:
    """A bundle exported before this field existed has no `shortcuts_enabled`
    key at all; importing it must not fail and must land on the default (on)."""
    session.add(SettingsRow(user_id=user_id, shortcuts_enabled=False))
    await session.commit()

    bundle_dict = json.loads(_bundle(theme="dark").model_dump_json())
    del bundle_dict["data"]["settings"]["shortcuts_enabled"]

    body = json.dumps({"mode": "replace", "bundle": bundle_dict}).encode()
    await perform_import(session, body, user_id=user_id, dry_run=False)

    settings = (await session.execute(select(SettingsRow))).scalar_one()
    assert settings.shortcuts_enabled is True


async def test_atomic_rollback_on_db_error_writes_no_card_no_audit(session, user_id) -> None:
    session.add(SettingsRow(user_id=user_id))
    await session.commit()

    body = json.dumps(
        {
            "mode": "merge",
            "bundle": json.loads(
                _bundle(
                    cards=[
                        _card_dict(id=_uid("card-a"), source_id="post-1"),
                        _card_dict(id=_uid("card-b"), source_id="post-2"),
                    ]
                ).model_dump_json()
            ),
        }
    ).encode()

    # Patch session.add to raise mid-loop to simulate a DB error.
    original_add = session.add
    call_count = [0]

    def failing_add(obj):
        call_count[0] += 1
        if call_count[0] == 2:
            raise RuntimeError("simulated DB error")
        original_add(obj)

    with patch.object(session, "add", side_effect=failing_add), pytest.raises(RuntimeError):
        await perform_import(session, body, user_id=user_id, dry_run=False)

    # After rollback: no cards, no audit.
    cards = (await session.execute(select(Card))).scalars().all()
    audits = (await session.execute(select(AuditEvent))).scalars().all()
    assert cards == []
    assert audits == []


# ---------------------------------------------------------------------------
# Outgoing posts tests
# ---------------------------------------------------------------------------


async def test_merge_inserts_outgoing_posts_for_imported_cards(session, user_id) -> None:
    session.add(SettingsRow(user_id=user_id))
    await session.commit()

    card = _card_dict(id=_uid("card-1"), source_id="post-1")
    post = _post_dict(id=_uid("op-1"), card_id=_uid("card-1"), state="draft", content="draft text")
    body = json.dumps(
        {
            "mode": "merge",
            "bundle": json.loads(_bundle(cards=[card], outgoing_posts=[post]).model_dump_json()),
        }
    ).encode()

    result = await perform_import(session, body, user_id=user_id, dry_run=False)

    posts = (await session.execute(select(OutgoingPost))).scalars().all()
    assert len(posts) == 1
    # id is a fresh UUID generated on insert; only check content and counts.
    assert posts[0].content == "draft text"
    assert result.drafts.added == 1
    assert result.drafts.skipped_existing == 0


async def test_merge_keeps_existing_card_draft_over_bundle_draft(session, user_id) -> None:
    """A card holds at most one draft (ux_outgoing_one_draft_per_card); the
    existing draft wins, like merge keeps existing card data."""
    session.add(SettingsRow(user_id=user_id))
    now = datetime.now(UTC)
    # Pre-insert a card and a post.
    existing_card = Card(
        id=_uid("card-1"),
        user_id=user_id,
        source="mattermost",
        source_id="post-1",
        track="todo",
        position=100,
        source_data={},
        created_at=now,
        updated_at=now,
    )
    session.add(existing_card)
    existing_post = OutgoingPost(
        id=_uid("op-existing"),
        card_id=_uid("card-1"),
        user_id=user_id,
        state="draft",
        content="original",
        created_at=now,
        updated_at=now,
    )
    session.add(existing_post)
    await session.commit()

    # Bundle carries a draft for the same card with different content.
    card = _card_dict(id=_uid("card-1"), source_id="post-1")
    post = _post_dict(
        id=_uid("op-existing"), card_id=_uid("card-1"), state="draft", content="duplicate"
    )
    body = json.dumps(
        {
            "mode": "merge",
            "bundle": json.loads(_bundle(cards=[card], outgoing_posts=[post]).model_dump_json()),
        }
    ).encode()

    result = await perform_import(session, body, user_id=user_id, dry_run=False)

    posts = (await session.execute(select(OutgoingPost))).scalars().all()
    # Still only one post, content unchanged.
    assert len(posts) == 1
    assert posts[0].content == "original"
    assert result.drafts.skipped_existing == 1
    assert result.drafts.added == 0


async def test_merge_reimport_does_not_duplicate_pending_scheduled_post(session, user_id) -> None:
    """The double-fire scenario: a UI-scheduled post carries a non-null
    idempotency_key while an imported record lands with None, so dedup must
    key on content, not on the idempotency key. A merge re-import of a backup
    taken while the post was pending must not insert a second scheduled row."""
    session.add(SettingsRow(user_id=user_id))
    now = datetime.now(UTC)
    future = now + timedelta(days=1)
    session.add(
        Card(
            id=_uid("card-1"),
            user_id=user_id,
            source="mattermost",
            source_id="post-1",
            track="todo",
            position=100,
            source_data={},
            created_at=now,
            updated_at=now,
        )
    )
    session.add(
        OutgoingPost(
            id=_uid("op-live"),
            card_id=_uid("card-1"),
            user_id=user_id,
            state="scheduled",
            content="tot morgen 09:00",
            scheduled_at=future,
            idempotency_key="ui-generated-uuid",
            created_at=now,
            updated_at=now,
        )
    )
    await session.commit()

    card = _card_dict(id=_uid("card-1"), source_id="post-1")
    post = _post_dict(
        id=_uid("op-live"),
        card_id=_uid("card-1"),
        state="scheduled",
        content="tot morgen 09:00",
        scheduled_at=future.isoformat(),
    )
    body = json.dumps(
        {
            "mode": "merge",
            "bundle": json.loads(_bundle(cards=[card], outgoing_posts=[post]).model_dump_json()),
        }
    ).encode()

    result = await perform_import(session, body, user_id=user_id, dry_run=False)

    posts = (await session.execute(select(OutgoingPost))).scalars().all()
    assert len(posts) == 1
    assert posts[0].idempotency_key == "ui-generated-uuid"  # the live row, untouched
    assert result.scheduled.added == 0
    assert result.scheduled.skipped_existing == 1


async def test_merge_imports_scheduled_post_even_when_card_has_a_draft(session, user_id) -> None:
    """A half-typed draft on the card must not shadow the bundle's scheduled
    post for that same card."""
    session.add(SettingsRow(user_id=user_id))
    now = datetime.now(UTC)
    future = now + timedelta(days=1)
    session.add(
        Card(
            id=_uid("card-1"),
            user_id=user_id,
            source="mattermost",
            source_id="post-1",
            track="todo",
            position=100,
            source_data={},
            created_at=now,
            updated_at=now,
        )
    )
    session.add(
        OutgoingPost(
            id=_uid("op-draft"),
            card_id=_uid("card-1"),
            user_id=user_id,
            state="draft",
            content="half-typed",
            created_at=now,
            updated_at=now,
        )
    )
    await session.commit()

    card = _card_dict(id=_uid("card-1"), source_id="post-1")
    post = _post_dict(
        id=_uid("op-sched"),
        card_id=_uid("card-1"),
        state="scheduled",
        content="geplande boodschap",
        scheduled_at=future.isoformat(),
    )
    body = json.dumps(
        {
            "mode": "merge",
            "bundle": json.loads(_bundle(cards=[card], outgoing_posts=[post]).model_dump_json()),
        }
    ).encode()

    result = await perform_import(session, body, user_id=user_id, dry_run=False)

    posts = (await session.execute(select(OutgoingPost))).scalars().all()
    by_state = {p.state: p for p in posts}
    assert set(by_state) == {"draft", "scheduled"}
    assert by_state["draft"].content == "half-typed"
    assert by_state["scheduled"].content == "geplande boodschap"
    assert result.scheduled.added == 1
    assert result.scheduled.skipped_existing == 0


async def test_card_with_draft_and_scheduled_posts_imports_both_idempotently(
    session, user_id
) -> None:
    """One card, a draft plus a scheduled post: both import; re-import adds nothing."""
    session.add(SettingsRow(user_id=user_id))
    future = datetime.now(UTC) + timedelta(days=1)

    card = _card_dict(id=_uid("card-1"), source_id="post-1")
    draft = _post_dict(id=_uid("op-d"), card_id=_uid("card-1"), state="draft", content="concept")
    sched = _post_dict(
        id=_uid("op-s"),
        card_id=_uid("card-1"),
        state="scheduled",
        content="gepland",
        scheduled_at=future.isoformat(),
    )
    body = json.dumps(
        {
            "mode": "merge",
            "bundle": json.loads(
                _bundle(cards=[card], outgoing_posts=[draft, sched]).model_dump_json()
            ),
        }
    ).encode()
    await session.commit()

    first = await perform_import(session, body, user_id=user_id, dry_run=False)
    assert first.drafts.added == 1
    assert first.scheduled.added == 1

    second = await perform_import(session, body, user_id=user_id, dry_run=False)
    assert second.drafts.added == 0
    assert second.drafts.skipped_existing == 1
    assert second.scheduled.added == 0
    assert second.scheduled.skipped_existing == 1

    posts = (await session.execute(select(OutgoingPost))).scalars().all()
    assert {p.state for p in posts} == {"draft", "scheduled"}
    assert len(posts) == 2


async def test_merge_skips_outgoing_post_when_card_not_imported(session, user_id) -> None:
    """A post whose card_id does not exist after merge must be silently skipped."""
    session.add(SettingsRow(user_id=user_id))
    await session.commit()

    # Bundle has a card and a post, but the card already exists (skipped in merge)
    # and the post references a card_id that was NOT imported (orphan post scenario).
    # We test the explicit case: post references a card_id not in the bundle at all.
    orphan_post = _post_dict(id=_uid("op-orphan"), card_id=_uid("nonexistent-card"), state="draft")
    card = _card_dict(id=_uid("card-1"), source_id="post-1")
    body = json.dumps(
        {
            "mode": "merge",
            "bundle": json.loads(
                _bundle(cards=[card], outgoing_posts=[orphan_post]).model_dump_json()
            ),
        }
    ).encode()

    await perform_import(session, body, user_id=user_id, dry_run=False)

    posts = (await session.execute(select(OutgoingPost))).scalars().all()
    # Orphan post skipped - no FK violation.
    assert posts == []


async def test_replace_clears_existing_posts_and_inserts_bundle_posts(session, user_id) -> None:
    """Replace mode: existing posts deleted; bundle posts inserted."""
    session.add(SettingsRow(user_id=user_id))
    now = datetime.now(UTC)
    old_card = Card(
        id=_uid("old-card"),
        user_id=user_id,
        source="mattermost",
        source_id="old-post",
        track="todo",
        completed_at=now,
        position=100,
        source_data={},
        created_at=now,
        updated_at=now,
    )
    session.add(old_card)
    old_post = OutgoingPost(
        id=_uid("old-op"),
        card_id=_uid("old-card"),
        user_id=user_id,
        state="draft",
        content="old draft",
        created_at=now,
        updated_at=now,
    )
    session.add(old_post)
    await session.commit()

    new_card = _card_dict(id=_uid("new-card"), source_id="new-post")
    new_post = _post_dict(id=_uid("new-op"), card_id=_uid("new-card"), state="draft")
    body = json.dumps(
        {
            "mode": "replace",
            "bundle": json.loads(
                _bundle(cards=[new_card], outgoing_posts=[new_post]).model_dump_json()
            ),
        }
    ).encode()

    result = await perform_import(session, body, user_id=user_id, dry_run=False)

    posts = (await session.execute(select(OutgoingPost))).scalars().all()
    assert len(posts) == 1
    # id is a fresh UUID generated on insert; only check count and counts.
    assert result.replaced_existing.drafts == 1
    assert result.replaced_existing.scheduled == 0
    assert result.drafts.added == 1


async def test_schedule_expired_transforms_overdue_scheduled_post_to_failed(
    session, user_id
) -> None:
    """Scheduled post with scheduled_at in the past must become failed after import."""
    session.add(SettingsRow(user_id=user_id))
    await session.commit()

    past_time = datetime.now(UTC) - timedelta(hours=3)
    card = _card_dict(id=_uid("card-1"), source_id="post-1")
    post = _post_dict(
        id=_uid("op-sched"),
        card_id=_uid("card-1"),
        state="scheduled",
        scheduled_at=past_time.isoformat(),
    )
    body = json.dumps(
        {
            "mode": "merge",
            "bundle": json.loads(_bundle(cards=[card], outgoing_posts=[post]).model_dump_json()),
        }
    ).encode()

    result = await perform_import(session, body, user_id=user_id, dry_run=False)

    posts = (await session.execute(select(OutgoingPost))).scalars().all()
    assert len(posts) == 1
    assert posts[0].state == "failed"
    assert posts[0].cancellation_reason == CancellationReason.SCHEDULE_EXPIRED
    assert "verlopen" in posts[0].last_error.lower()
    assert result.scheduled.schedule_expired == 1


async def test_schedule_expired_not_applied_to_future_scheduled_post(session, user_id) -> None:
    """A post scheduled in the future must remain in 'scheduled' state."""
    session.add(SettingsRow(user_id=user_id))
    await session.commit()

    future_time = datetime.now(UTC) + timedelta(hours=2)
    card = _card_dict(id=_uid("card-1"), source_id="post-1")
    post = _post_dict(
        id=_uid("op-future"),
        card_id=_uid("card-1"),
        state="scheduled",
        scheduled_at=future_time.isoformat(),
    )
    body = json.dumps(
        {
            "mode": "merge",
            "bundle": json.loads(_bundle(cards=[card], outgoing_posts=[post]).model_dump_json()),
        }
    ).encode()

    result = await perform_import(session, body, user_id=user_id, dry_run=False)

    posts = (await session.execute(select(OutgoingPost))).scalars().all()
    assert len(posts) == 1
    assert posts[0].state == "scheduled"
    assert result.scheduled.schedule_expired == 0


async def test_dry_run_reports_schedule_expired_count_without_writing(session, user_id) -> None:
    """Dry-run must predict schedule_expired without making DB changes."""
    session.add(SettingsRow(user_id=user_id))
    await session.commit()

    past_time = datetime.now(UTC) - timedelta(hours=1)
    card = _card_dict(id=_uid("card-1"), source_id="post-1")
    post = _post_dict(
        id=_uid("op-sched"),
        card_id=_uid("card-1"),
        state="scheduled",
        scheduled_at=past_time.isoformat(),
    )
    body = json.dumps(
        {
            "mode": "merge",
            "bundle": json.loads(_bundle(cards=[card], outgoing_posts=[post]).model_dump_json()),
        }
    ).encode()

    result = await perform_import(session, body, user_id=user_id, dry_run=True)

    assert result.dry_run is True
    assert result.scheduled.schedule_expired == 1
    # Nothing written.
    posts = (await session.execute(select(OutgoingPost))).scalars().all()
    assert posts == []


# ---------------------------------------------------------------------------
# Cross-user import scenarios
# ---------------------------------------------------------------------------


async def test_two_users_can_import_the_same_bundle_without_collision(session) -> None:
    """Sam and Noor can both import the same backup on one instance.

    Card.id is globally UNIQUE, but the import-service generates fresh UUIDs
    on insert. Same source_id under different user_id is allowed by the
    composite-unique constraint.
    """
    from waggle.models import User
    from waggle.models.base import utcnow

    sam = User(
        oidc_sub="sam-test", email="sam@example.com", terms_accepted_at=utcnow(), terms_version=1
    )
    noor = User(
        oidc_sub="noor-test", email="noor@example.com", terms_accepted_at=utcnow(), terms_version=1
    )
    session.add_all([sam, noor])
    await session.flush()  # populate sam.id / noor.id before referencing them
    session.add_all([SettingsRow(user_id=sam.id), SettingsRow(user_id=noor.id)])
    await session.commit()

    bundle_dict = json.loads(
        _bundle(
            cards=[
                _card_dict(id=_uid("shared-uuid-a"), source_id="post-1"),
                _card_dict(id=_uid("shared-uuid-b"), source_id="post-2"),
            ]
        ).model_dump_json()
    )
    body = json.dumps({"mode": "merge", "bundle": bundle_dict}).encode()

    sam_result = await perform_import(session, body, user_id=sam.id, dry_run=False)
    noor_result = await perform_import(session, body, user_id=noor.id, dry_run=False)

    assert sam_result.cards.added == 2
    assert noor_result.cards.added == 2

    sam_cards = (await session.execute(select(Card).where(Card.user_id == sam.id))).scalars().all()
    noor_cards = (
        (await session.execute(select(Card).where(Card.user_id == noor.id))).scalars().all()
    )
    assert len(sam_cards) == 2
    assert len(noor_cards) == 2
    # IDs differ across users (fresh UUID per insert) - no global collision.
    assert {c.id for c in sam_cards}.isdisjoint({c.id for c in noor_cards})
    # Source-IDs match (same backup), but each user owns its own copy.
    assert {c.source_id for c in sam_cards} == {"post-1", "post-2"}
    assert {c.source_id for c in noor_cards} == {"post-1", "post-2"}


async def test_re_importing_same_bundle_is_idempotent_for_one_user(session, user_id) -> None:
    """Sam imports the same backup twice in merge mode - second call is a no-op."""
    session.add(SettingsRow(user_id=user_id))
    await session.commit()

    bundle_dict = json.loads(
        _bundle(
            cards=[_card_dict(id=_uid("card-x"), source_id="post-1")],
            outgoing_posts=[_post_dict(id=_uid("op-x"), card_id=_uid("card-x"), state="draft")],
        ).model_dump_json()
    )
    body = json.dumps({"mode": "merge", "bundle": bundle_dict}).encode()

    first = await perform_import(session, body, user_id=user_id, dry_run=False)
    second = await perform_import(session, body, user_id=user_id, dry_run=False)

    assert first.cards.added == 1
    assert first.drafts.added == 1
    # Second call: card source_id already exists; outgoing-post matches the
    # (card_id, scheduled_at, content) key of the first import; both are skipped.
    assert second.cards.added == 0
    assert second.cards.skipped_existing == 1
    assert second.drafts.added == 0
    assert second.drafts.skipped_existing == 1

    cards = (await session.execute(select(Card).where(Card.user_id == user_id))).scalars().all()
    posts = (
        (await session.execute(select(OutgoingPost).where(OutgoingPost.user_id == user_id)))
        .scalars()
        .all()
    )
    assert len(cards) == 1
    assert len(posts) == 1


# ---------------------------------------------------------------------------
# Reply destination round-trips through export and import (task 3b)
# ---------------------------------------------------------------------------


async def test_channel_destination_round_trips_through_export_and_import(session, user_id) -> None:
    """A channel-destined scheduled post must not come back as a thread reply."""
    from waggle.services.export_service import build_export_bundle

    session.add(SettingsRow(user_id=user_id))
    now = datetime.now(UTC)
    future = now + timedelta(days=1)
    card = Card(
        id=_uid("card-1"),
        user_id=user_id,
        source="mattermost",
        source_id="post-1",
        track="todo",
        position=100,
        source_data={"channel_id": "chan-1"},
        created_at=now,
        updated_at=now,
    )
    session.add(card)
    session.add(
        OutgoingPost(
            id=_uid("op-channel"),
            card_id=_uid("card-1"),
            user_id=user_id,
            state="scheduled",
            content="naar het kanaal",
            scheduled_at=future,
            destination=OutgoingDestination.CHANNEL,
            created_at=now,
            updated_at=now,
        )
    )
    await session.commit()

    bundle = await build_export_bundle(session, user_id)
    record = next(p for p in bundle.data.outgoing_posts if p.id == _uid("op-channel"))
    assert record.destination == OutgoingDestination.CHANNEL

    body = json.dumps({"mode": "replace", "bundle": json.loads(bundle.model_dump_json())}).encode()
    await perform_import(session, body, user_id=user_id, dry_run=False)

    posts = (await session.execute(select(OutgoingPost))).scalars().all()
    assert len(posts) == 1
    assert posts[0].destination == OutgoingDestination.CHANNEL


@pytest.mark.parametrize("destination", ["thread", "channel"])
async def test_imported_card_row_keeps_no_channel_of_its_own(session, user_id, destination) -> None:
    """A card row resolves its channel from the card at send time, so the
    channel columns a bundle puts on it are dropped rather than honoured - and
    an edited bundle has nothing left to aim a queued post with."""
    session.add(SettingsRow(user_id=user_id))
    future = datetime.now(UTC) + timedelta(days=1)

    card = _card_dict(
        id=_uid("card-1"), source_id="post-1", source_data={"channel_id": "eigen-kanaal"}
    )
    post = _post_dict(
        id=_uid("op-1"),
        card_id=_uid("card-1"),
        state="scheduled",
        scheduled_at=future.isoformat(),
        destination=destination,
        channel_id="vreemd-kanaal",
        channel_display_name="Directie",
        team_display_name="Rijk",
        channel_type="O",
    )
    body = json.dumps(
        {
            "mode": "replace",
            "bundle": json.loads(_bundle(cards=[card], outgoing_posts=[post]).model_dump_json()),
        }
    ).encode()

    await perform_import(session, body, user_id=user_id, dry_run=False)

    posts = (await session.execute(select(OutgoingPost))).scalars().all()
    assert len(posts) == 1
    assert posts[0].state == "scheduled"
    assert posts[0].destination == destination
    assert posts[0].channel_id is None
    assert posts[0].channel_display_name is None
    assert posts[0].team_display_name is None
    assert posts[0].channel_type is None


async def test_bundle_without_destination_key_imports_as_thread(session, user_id) -> None:
    """A bundle exported before `destination` existed has no such key at all;
    importing it must land on THREAD, not silently become channel-destined."""
    session.add(SettingsRow(user_id=user_id))

    card = _card_dict(id=_uid("card-1"), source_id="post-1")
    post = _post_dict(id=_uid("op-1"), card_id=_uid("card-1"), state="draft", content="oude export")
    bundle_dict = json.loads(_bundle(cards=[card], outgoing_posts=[post]).model_dump_json())
    del bundle_dict["data"]["outgoing_posts"][0]["destination"]

    body = json.dumps({"mode": "replace", "bundle": bundle_dict}).encode()
    await perform_import(session, body, user_id=user_id, dry_run=False)

    posts = (await session.execute(select(OutgoingPost))).scalars().all()
    assert len(posts) == 1
    assert posts[0].destination == OutgoingDestination.THREAD


def _reply_draft_dict(label: str, content: str, root_id: str | None = "draad-1") -> dict:
    return _post_dict(
        id=_uid(label),
        card_id=None,
        state="draft",
        content=content,
        channel_id="kanaal-1",
        root_id=root_id,
    )


async def test_reply_drafts_round_trip_with_their_thread(session, user_id) -> None:
    """Two concepts for one thread both land: a thread may hold several."""
    session.add(SettingsRow(user_id=user_id))
    body = json.dumps(
        {
            "mode": "replace",
            "bundle": json.loads(
                _bundle(
                    outgoing_posts=[
                        _reply_draft_dict("rd-1", "eerste"),
                        _reply_draft_dict("rd-2", "tweede"),
                    ]
                ).model_dump_json()
            ),
        }
    ).encode()

    await perform_import(session, body, user_id=user_id, dry_run=False)

    posts = (await session.execute(select(OutgoingPost))).scalars().all()
    assert sorted((p.root_id, p.content) for p in posts) == [
        ("draad-1", "eerste"),
        ("draad-1", "tweede"),
    ]


async def test_merge_reimport_skips_a_reply_draft_it_already_has(session, user_id) -> None:
    session.add(SettingsRow(user_id=user_id))
    bundle = json.loads(
        _bundle(outgoing_posts=[_reply_draft_dict("rd-1", "half af")]).model_dump_json()
    )
    for _ in range(2):
        body = json.dumps({"mode": "merge", "bundle": bundle}).encode()
        result = await perform_import(session, body, user_id=user_id, dry_run=False)

    posts = (await session.execute(select(OutgoingPost))).scalars().all()
    assert [p.content for p in posts] == ["half af"]
    assert result.drafts.skipped_existing == 1


async def test_a_reply_draft_is_not_taken_for_a_new_message_with_the_same_text(
    session, user_id
) -> None:
    """Same channel, same text: only the thread tells them apart, so it is part
    of the merge key."""
    session.add(SettingsRow(user_id=user_id))
    now = datetime.now(UTC)
    session.add(
        OutgoingPost(
            id=_uid("nm-existing"),
            user_id=user_id,
            card_id=None,
            channel_id="kanaal-1",
            state="draft",
            content="zelfde tekst",
            created_at=now,
            updated_at=now,
        )
    )
    await session.commit()
    body = json.dumps(
        {
            "mode": "merge",
            "bundle": json.loads(
                _bundle(
                    outgoing_posts=[_reply_draft_dict("rd-1", "zelfde tekst")]
                ).model_dump_json()
            ),
        }
    ).encode()

    result = await perform_import(session, body, user_id=user_id, dry_run=False)

    posts = (await session.execute(select(OutgoingPost))).scalars().all()
    assert sorted((p.root_id or "") for p in posts) == ["", "draad-1"]
    assert result.drafts.added == 1
