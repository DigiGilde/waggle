"""Integration tests for export_service."""

import uuid
from datetime import UTC, datetime, timedelta

from waggle.models import Card, OutgoingPost, SettingsRow
from waggle.schemas.portable_data import PlainBundle
from waggle.services.export_service import build_export_bundle


async def test_build_bundle_with_empty_db_returns_empty_cards(session, user_id) -> None:
    session.add(SettingsRow(user_id=user_id))
    await session.commit()

    bundle = await build_export_bundle(session, user_id)
    assert isinstance(bundle, PlainBundle)
    assert bundle.format_version == 1
    assert bundle.data.cards == []
    assert bundle.data.settings.sync_interval_seconds == 300  # default
    assert bundle.data.settings.theme == "system"


async def test_build_bundle_includes_all_cards(session, user_id) -> None:
    session.add(SettingsRow(user_id=user_id))
    now = datetime.now(UTC)
    for i in range(3):
        session.add(
            Card(
                user_id=user_id,
                source="mattermost",
                source_id=f"post-{i}",
                track="todo",
                started_at=now,
                position=100 + i,
                source_data={"channel_id": "ch1"},
                created_at=now,
                updated_at=now,
            )
        )
    await session.commit()

    bundle = await build_export_bundle(session, user_id)
    assert len(bundle.data.cards) == 3
    sources = {c.source_id for c in bundle.data.cards}
    assert sources == {"post-0", "post-1", "post-2"}


async def test_build_bundle_excludes_runtime_state(session, user_id) -> None:
    """Cleanup-fields and thread_root_id should not leak into the bundle."""
    session.add(SettingsRow(user_id=user_id))
    now = datetime.now(UTC)
    session.add(
        Card(
            user_id=user_id,
            source="mattermost",
            source_id="post-x",
            track="todo",
            completed_at=now,
            position=100,
            source_data={},
            created_at=now,
            updated_at=now,
            cleanup_status="pending",
            cleanup_attempts=2,
            cleanup_last_error="oops",
            thread_root_id="root-1",
        )
    )
    await session.commit()

    bundle = await build_export_bundle(session, user_id)
    record = bundle.data.cards[0]
    record_dict = record.model_dump()
    assert "cleanup_status" not in record_dict
    assert "cleanup_attempts" not in record_dict
    assert "cleanup_last_error" not in record_dict
    assert "thread_root_id" not in record_dict


async def test_build_bundle_settings_reflects_current_values(session, user_id) -> None:
    session.add(
        SettingsRow(
            user_id=user_id,
            sync_interval_seconds=600,
            theme="dark",
            open_links_in_desktop_app=True,
            shortcuts_enabled=False,
        )
    )
    await session.commit()

    bundle = await build_export_bundle(session, user_id)
    assert bundle.data.settings.sync_interval_seconds == 600
    assert bundle.data.settings.theme == "dark"
    assert bundle.data.settings.open_links_in_desktop_app is True
    assert bundle.data.settings.shortcuts_enabled is False


async def test_build_bundle_exported_at_is_recent_utc(session, user_id) -> None:
    session.add(SettingsRow(user_id=user_id))
    await session.commit()

    bundle = await build_export_bundle(session, user_id)
    assert bundle.exported_at.tzinfo is not None
    delta = abs((datetime.now(UTC) - bundle.exported_at).total_seconds())
    assert delta < 5


async def test_build_bundle_empty_outgoing_posts_when_none_exist(session, user_id) -> None:
    session.add(SettingsRow(user_id=user_id))
    await session.commit()

    bundle = await build_export_bundle(session, user_id)
    assert bundle.data.outgoing_posts == []


async def _seed_card_with_post(
    session, user_id: uuid.UUID, *, card_id: uuid.UUID, state: str, scheduled_at=None
):
    now = datetime.now(UTC)
    card = Card(
        id=card_id,
        user_id=user_id,
        source="mattermost",
        source_id=f"src-{card_id}",
        track="todo",
        started_at=now,
        position=100,
        source_data={},
        created_at=now,
        updated_at=now,
    )
    session.add(card)
    post = OutgoingPost(
        card_id=card_id,
        user_id=user_id,
        state=state,
        content="hello world",
        scheduled_at=scheduled_at,
        created_at=now,
        updated_at=now,
    )
    session.add(post)
    await session.commit()
    return post


async def test_build_bundle_includes_draft_outgoing_posts(session, user_id) -> None:
    session.add(SettingsRow(user_id=user_id))
    await session.flush()
    card_id = uuid.uuid4()
    post = await _seed_card_with_post(session, user_id, card_id=card_id, state="draft")

    bundle = await build_export_bundle(session, user_id)
    assert len(bundle.data.outgoing_posts) == 1
    rec = bundle.data.outgoing_posts[0]
    assert rec.id == post.id
    assert rec.state == "draft"
    assert rec.content == "hello world"
    assert rec.card_id == card_id


async def test_build_bundle_includes_scheduled_outgoing_posts(session, user_id) -> None:
    session.add(SettingsRow(user_id=user_id))
    await session.flush()
    future = datetime.now(UTC) + timedelta(hours=2)
    await _seed_card_with_post(
        session, user_id, card_id=uuid.uuid4(), state="scheduled", scheduled_at=future
    )

    bundle = await build_export_bundle(session, user_id)
    assert len(bundle.data.outgoing_posts) == 1
    assert bundle.data.outgoing_posts[0].scheduled_at is not None


async def test_build_bundle_skips_sending_outgoing_posts(session, user_id) -> None:
    """Posts in 'sending' state are transient and must not be exported."""
    session.add(SettingsRow(user_id=user_id))
    await session.flush()
    await _seed_card_with_post(session, user_id, card_id=uuid.uuid4(), state="sending")

    bundle = await build_export_bundle(session, user_id)
    assert bundle.data.outgoing_posts == []


async def test_build_bundle_includes_sent_failed_cancelled_posts(session, user_id) -> None:
    """Terminal states (sent, failed, cancelled) should be exported."""
    session.add(SettingsRow(user_id=user_id))
    now = datetime.now(UTC)
    for idx, state in enumerate(["sent", "failed", "cancelled"]):
        card_id = uuid.uuid4()
        card = Card(
            id=card_id,
            user_id=user_id,
            source="mattermost",
            source_id=f"src-{idx}",
            track="todo",
            completed_at=now,
            position=100 + idx,
            source_data={},
            created_at=now,
            updated_at=now,
        )
        session.add(card)
        session.add(
            OutgoingPost(
                card_id=card_id,
                user_id=user_id,
                state=state,
                content="msg",
                created_at=now,
                updated_at=now,
            )
        )
    await session.commit()

    bundle = await build_export_bundle(session, user_id)
    exported_states = {p.state for p in bundle.data.outgoing_posts}
    assert exported_states == {"sent", "failed", "cancelled"}


async def test_build_bundle_includes_dm_and_targetless_new_message_drafts(session, user_id) -> None:
    """A DM-targeted draft (no channel yet) and a target-less draft export with
    their target fields intact."""
    session.add(SettingsRow(user_id=user_id))
    now = datetime.now(UTC)
    session.add(
        OutgoingPost(
            user_id=user_id,
            card_id=None,
            state="draft",
            content="dm-concept",
            dm_user_id="dmuseraaaaaaaaaaaaaaaaaaaa",
            dm_display_name="Noor",
            created_at=now,
            updated_at=now,
        )
    )
    session.add(
        OutgoingPost(
            user_id=user_id,
            card_id=None,
            state="draft",
            content="nog-geen-doel",
            created_at=now,
            updated_at=now,
        )
    )
    await session.commit()

    bundle = await build_export_bundle(session, user_id)
    by_content = {r.content: r for r in bundle.data.outgoing_posts}
    assert set(by_content) == {"dm-concept", "nog-geen-doel"}
    dm = by_content["dm-concept"]
    assert dm.channel_id is None
    assert dm.dm_user_id == "dmuseraaaaaaaaaaaaaaaaaaaa"
    assert dm.dm_display_name == "Noor"
    targetless = by_content["nog-geen-doel"]
    assert targetless.channel_id is None
    assert targetless.dm_user_id is None
    assert targetless.dm_display_name is None


async def test_build_bundle_excludes_runtime_fields_from_outgoing_posts(session, user_id) -> None:
    """Excluded fields (files, idempotency_key, etc.) must not appear in the record."""
    session.add(SettingsRow(user_id=user_id))
    await session.flush()
    await _seed_card_with_post(session, user_id, card_id=uuid.uuid4(), state="draft")

    bundle = await build_export_bundle(session, user_id)
    rec = bundle.data.outgoing_posts[0]
    rec_dict = rec.model_dump()
    for excluded in (
        "sent_at",
        "sent_post_id",
        "sending_attempts",
        "last_error",
        "last_attempt_at",
        "idempotency_key",
        "thread_baseline",
        "files",
        "cancellation_reason",
        "cancellation_detail",
    ):
        assert excluded not in rec_dict, f"excluded field '{excluded}' leaked into record"


# ---------------------------------------------------------------------------
# Cross-user isolation
# ---------------------------------------------------------------------------


async def test_export_only_includes_requesters_own_data(session, user_id) -> None:
    """Sam's export must not contain Noor's cards, posts, or settings.

    Borgt dat build_export_bundle queries op user_id filtert. Zonder die
    filter zou een gebruiker via export-knop bij het bestand van een
    andere gebruiker kunnen.
    """
    from waggle.models import User
    from waggle.models.base import utcnow

    # Seed sam (the requester) with the synthetic dev-user-id from the fixture.
    session.add(SettingsRow(user_id=user_id, sync_interval_seconds=300, theme="dark"))
    session.add(
        Card(
            user_id=user_id,
            source="mattermost",
            source_id="sam-post-1",
            track="todo",
            position=100,
            source_data={"author_username": "sam"},
            notes="sam's notitie",
            created_at=utcnow(),
            updated_at=utcnow(),
        )
    )

    # Seed noor as a separate user with her own card, settings, and post.
    noor = User(
        oidc_sub="noor-test", email="noor@example.com", terms_accepted_at=utcnow(), terms_version=1
    )
    session.add(noor)
    await session.flush()
    noor_card = Card(
        user_id=noor.id,
        source="mattermost",
        source_id="noor-post-1",
        track="reading_list",
        position=200,
        source_data={"author_username": "noor"},
        notes="noor's privé-notitie - mag niet in sam's export",
        created_at=utcnow(),
        updated_at=utcnow(),
    )
    session.add(noor_card)
    await session.flush()
    session.add(SettingsRow(user_id=noor.id, sync_interval_seconds=1800, theme="light"))
    session.add(
        OutgoingPost(
            user_id=noor.id,
            card_id=noor_card.id,
            state="draft",
            content="noor's draft",
            created_at=utcnow(),
            updated_at=utcnow(),
        )
    )
    await session.commit()

    # Export as sam - must contain ONLY sam's data.
    bundle = await build_export_bundle(session, user_id)

    source_ids = {c.source_id for c in bundle.data.cards}
    assert source_ids == {"sam-post-1"}, f"export bevat data van andere gebruiker(s): {source_ids}"

    # Settings reflect sam, not noor.
    assert bundle.data.settings.theme == "dark"
    assert bundle.data.settings.sync_interval_seconds == 300

    # No outgoing posts: sam has none, noor's draft must not leak.
    assert bundle.data.outgoing_posts == []

    # And just to be thorough: nothing in source_data hints at noor.
    for c in bundle.data.cards:
        assert "noor" not in str(c.source_data).lower()
        assert "noor" not in (c.notes or "").lower()


async def test_build_bundle_carries_the_thread_of_a_reply_draft(session, user_id) -> None:
    session.add(SettingsRow(user_id=user_id))
    now = datetime.now(UTC)
    session.add(
        OutgoingPost(
            id=uuid.uuid4(),
            user_id=user_id,
            card_id=None,
            channel_id="kanaal-1",
            root_id="draad-1",
            state="draft",
            content="half af",
            created_at=now,
            updated_at=now,
        )
    )
    await session.commit()

    bundle = await build_export_bundle(session, user_id)

    [record] = bundle.data.outgoing_posts
    assert (record.card_id, record.root_id, record.content) == (None, "draad-1", "half af")
