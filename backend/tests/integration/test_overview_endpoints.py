"""Integration tests for the three overview endpoints."""

from datetime import UTC, datetime, timedelta

import pytest

from waggle.models import Card, OutgoingPost, User
from waggle.models.outgoing_post import OutgoingState


async def _seed_card(
    session,
    user_id: str,
    *,
    source_id: str,
    notes: str = "",
    completed_at: datetime | None = None,
    track: str = "inbox",
) -> Card:
    card = Card(
        user_id=user_id,
        source="mattermost",
        source_id=source_id,
        track=track,
        position=100,
        source_data={},
        notes=notes,
        completed_at=completed_at,
    )
    session.add(card)
    await session.flush()
    return card


async def _seed_op(session, user_id: str, card: Card, *, state: str, content: str):
    op = OutgoingPost(
        user_id=user_id,
        card_id=card.id,
        state=state,
        content=content,
        scheduled_at=(
            datetime.now(UTC) + timedelta(hours=1) if state == OutgoingState.SCHEDULED else None
        ),
    )
    session.add(op)
    await session.flush()
    return op


@pytest.mark.asyncio
async def test_list_drafts_returns_only_drafts(logged_in_client, session, user_id) -> None:
    card = await _seed_card(session, user_id, source_id="p-drafts")
    await _seed_op(session, user_id, card, state=OutgoingState.DRAFT, content="concept")
    await _seed_op(session, user_id, card, state=OutgoingState.SCHEDULED, content="ingepland")
    await session.commit()

    r = await logged_in_client.get("/api/drafts")

    assert r.status_code == 200
    assert [d["content"] for d in r.json()["items"]] == ["concept"]


@pytest.mark.asyncio
async def test_list_drafts_is_scoped_to_the_caller(logged_in_client, session, user_id) -> None:
    other = User(oidc_sub="sub-other", email="other@example.com", terms_version=1)
    session.add(other)
    await session.flush()
    other_card = await _seed_card(session, other.id, source_id="p-other")
    await _seed_op(
        session, other.id, other_card, state=OutgoingState.DRAFT, content="van iemand anders"
    )
    await session.commit()

    r = await logged_in_client.get("/api/drafts")

    assert r.json()["items"] == []


@pytest.mark.asyncio
async def test_list_drafts_includes_new_message_new_message_draft(
    logged_in_client, session, user_id
) -> None:
    """A new-message draft (card_id NULL) must serialize, not 500.

    Regression: DraftRead.card_id used to be a required non-null str, so an
    existing new-message draft made GET /api/drafts raise and blanked the whole
    Concepten page (card-attached drafts included).
    """
    card = await _seed_card(session, user_id, source_id="p-mixed")
    await _seed_op(session, user_id, card, state=OutgoingState.DRAFT, content="antwoord-concept")
    session.add(
        OutgoingPost(
            user_id=user_id,
            card_id=None,
            state=OutgoingState.DRAFT,
            content="nieuw-bericht-concept",
            channel_id="c" * 26,
            channel_type="O",
            channel_display_name="off-topic",
            team_display_name="Team X",
        )
    )
    await session.commit()

    r = await logged_in_client.get("/api/drafts")

    assert r.status_code == 200, r.text
    by_content = {d["content"]: d for d in r.json()["items"]}
    assert set(by_content) == {"antwoord-concept", "nieuw-bericht-concept"}
    new_message = by_content["nieuw-bericht-concept"]
    assert new_message["card_id"] is None
    assert new_message["channel_display_name"] == "off-topic"
    assert new_message["team_display_name"] == "Team X"


@pytest.mark.asyncio
async def test_state_everything_includes_sent(logged_in_client, session, user_id) -> None:
    card = await _seed_card(session, user_id, source_id="p-outbox")
    await _seed_op(session, user_id, card, state=OutgoingState.SENT, content="verzonden")
    await _seed_op(session, user_id, card, state=OutgoingState.SCHEDULED, content="ingepland")
    await session.commit()

    r = await logged_in_client.get("/api/scheduled-posts?state=everything")

    assert sorted(p["state"] for p in r.json()["items"]) == ["scheduled", "sent"]


@pytest.mark.asyncio
async def test_state_all_still_excludes_sent(logged_in_client, session, user_id) -> None:
    card = await _seed_card(session, user_id, source_id="p-outbox-all")
    await _seed_op(session, user_id, card, state=OutgoingState.SENT, content="verzonden")
    await _seed_op(session, user_id, card, state=OutgoingState.SCHEDULED, content="ingepland")
    await session.commit()

    r = await logged_in_client.get("/api/scheduled-posts?state=all")

    assert [p["state"] for p in r.json()["items"]] == ["scheduled"]


@pytest.mark.asyncio
async def test_state_everything_excludes_drafts(logged_in_client, session, user_id) -> None:
    """A draft is not outgoing post: it has never been sent anywhere."""
    card = await _seed_card(session, user_id, source_id="p-outbox-draft")
    await _seed_op(session, user_id, card, state=OutgoingState.DRAFT, content="concept")
    await session.commit()

    r = await logged_in_client.get("/api/scheduled-posts?state=everything")

    assert r.json()["items"] == []


@pytest.mark.asyncio
async def test_cards_has_notes_filter(logged_in_client, session, user_id) -> None:
    await _seed_card(session, user_id, source_id="p-note", notes="let op")
    await _seed_card(session, user_id, source_id="p-plain")
    await session.commit()

    r = await logged_in_client.get("/api/cards?has_notes=true")

    assert [c["notes"] for c in r.json()["items"]] == ["let op"]


@pytest.mark.asyncio
async def test_cards_without_the_filter_returns_both(logged_in_client, session, user_id) -> None:
    await _seed_card(session, user_id, source_id="p-note2", notes="let op")
    await _seed_card(session, user_id, source_id="p-plain2")
    await session.commit()

    r = await logged_in_client.get("/api/cards")

    assert len(r.json()["items"]) == 2


@pytest.mark.asyncio
async def test_cards_has_notes_filter_excludes_whitespace_only_notes(
    logged_in_client, session, user_id
) -> None:
    """A whitespace-only note is treated as blank, same as retention_service's
    purge_completed_cards - otherwise a card would show under "Notities" and
    then get purged by the sweep anyway."""
    await _seed_card(session, user_id, source_id="p-whitespace", notes="  \n\t  ")
    await _seed_card(session, user_id, source_id="p-real-note", notes="let op")
    await session.commit()

    r = await logged_in_client.get("/api/cards?has_notes=true")

    body = r.json()
    assert [c["notes"] for c in body["items"]] == ["let op"]
    assert body["total"] == 1


@pytest.mark.asyncio
async def test_cards_has_notes_includes_reading_list_track(
    logged_in_client, session, user_id
) -> None:
    """Notities must show every noted card, not just inbox ones: the
    retention sweep (purge_completed_cards) spares noted cards on both
    tracks, so a noted reading-list card needs an overview too."""
    await _seed_card(
        session, user_id, source_id="p-note-reading", notes="bewaren", track="reading_list"
    )
    await _seed_card(session, user_id, source_id="p-plain-reading", track="reading_list")
    await session.commit()

    r = await logged_in_client.get("/api/cards?has_notes=true")

    assert [c["notes"] for c in r.json()["items"]] == ["bewaren"]


@pytest.mark.asyncio
async def test_cards_has_notes_ignores_stage(logged_in_client, session, user_id) -> None:
    """has_notes=true takes priority over stage and returns noted cards in any
    completion state. This is the documented contract (see list_cards'
    docstring): a refactor that makes the two filters compose must fail this
    test and be a deliberate decision, not an accident."""
    await _seed_card(session, user_id, source_id="p-note-open", notes="let op")
    await _seed_card(
        session,
        user_id,
        source_id="p-note-done",
        notes="ook let op",
        completed_at=datetime.now(UTC),
    )
    await session.commit()

    r = await logged_in_client.get("/api/cards?stage=voltooid&has_notes=true")

    assert sorted(c["notes"] for c in r.json()["items"]) == ["let op", "ook let op"]
