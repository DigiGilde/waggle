"""Integration tests for cards endpoints."""

import uuid

from waggle.models import Card


async def _seed_card(session, user_id, **overrides) -> Card:
    overrides.setdefault("user_id", user_id)
    defaults = {
        "source": "mattermost",
        "source_id": "post-1",
        "track": "inbox",
        "position": 100,
        "source_data": {"message": "hello", "channel_name": "dev"},
    }
    defaults.update(overrides)
    card = Card(**defaults)
    session.add(card)
    await session.commit()
    return card


async def test_list_cards_requires_auth(client) -> None:
    r = await client.get("/api/cards")
    assert r.status_code == 401


async def test_list_cards_empty(logged_in_client) -> None:
    r = await logged_in_client.get("/api/cards")
    assert r.status_code == 200
    body = r.json()
    assert body["items"] == []
    assert body["total"] == 0


async def test_list_cards_returns_items(session, user_id, logged_in_client) -> None:
    await _seed_card(session, user_id, source_id="a", position=100)
    await _seed_card(session, user_id, source_id="b", position=200)
    r = await logged_in_client.get("/api/cards")
    assert r.status_code == 200
    body = r.json()
    assert body["total"] == 2
    assert {c["source_id"] for c in body["items"]} == {"a", "b"}


async def test_patch_card_sets_started_at(session, user_id, logged_in_client) -> None:
    from datetime import UTC, datetime

    card = await _seed_card(session, user_id)
    now = datetime.now(UTC).isoformat()
    r = await logged_in_client.patch(f"/api/cards/{card.id}", json={"started_at": now})
    assert r.status_code == 200
    assert r.json()["started_at"] is not None


async def test_patch_card_to_completed_sets_cleanup_pending_for_mm(
    session, user_id, logged_in_client
) -> None:
    from datetime import UTC, datetime

    card = await _seed_card(session, user_id, source="mattermost")
    now = datetime.now(UTC).isoformat()
    r = await logged_in_client.patch(f"/api/cards/{card.id}", json={"completed_at": now})
    assert r.status_code == 200
    body = r.json()
    assert body["completed_at"] is not None
    assert body["cleanup_status"] == "pending"


async def test_patch_card_bubble_up_set_and_clear(session, user_id, logged_in_client) -> None:
    from datetime import UTC, datetime, timedelta

    card = await _seed_card(session, user_id)
    future = (datetime.now(UTC) + timedelta(hours=3)).isoformat()
    r = await logged_in_client.patch(f"/api/cards/{card.id}", json={"bubble_up_at": future})
    assert r.status_code == 200
    body = r.json()
    assert body["bubble_up_at"] is not None
    # is_bubbled is derived from bubble_up_at vs server-now at response time.
    # Future bubble_up_at -> True; null -> False.
    assert body["is_bubbled"] is True
    # Explicit null -> clear.
    r = await logged_in_client.patch(f"/api/cards/{card.id}", json={"bubble_up_at": None})
    body = r.json()
    assert body["bubble_up_at"] is None
    assert body["is_bubbled"] is False


async def test_patch_card_bubble_up_rejects_a_naive_datetime(
    session, user_id, logged_in_client
) -> None:
    """A naive bubble_up_at used to be read as UTC, silently shifting a snooze
    by the caller's offset. It is refused at the edge instead."""
    card = await _seed_card(session, user_id, source_id="naive-bubble")
    r = await logged_in_client.patch(
        f"/api/cards/{card.id}", json={"bubble_up_at": "2030-01-01T10:00:00"}
    )
    assert r.status_code == 422


async def test_patch_card_rejects_unknown_track_with_422(
    session, user_id, logged_in_client
) -> None:
    """CardTrack is a StrEnum; an unlisted value must be a 422, not a 500 from
    the model's own CHECK-backed enum column."""
    card = await _seed_card(session, user_id, source_id="bad-track")
    r = await logged_in_client.patch(f"/api/cards/{card.id}", json={"track": "archived"})
    assert r.status_code == 422


async def test_patch_card_bubble_up_serialises_with_a_z_suffix(
    session, user_id, logged_in_client
) -> None:
    """The wire format is Z-suffixed UTC, not +00:00. A field typed as a bare
    datetime would emit +00:00 and no unit test would notice."""
    card = await _seed_card(session, user_id, source_id="z-suffix")
    r = await logged_in_client.patch(
        f"/api/cards/{card.id}", json={"bubble_up_at": "2030-01-01T12:00:00+02:00"}
    )
    assert r.status_code == 200
    body = r.json()
    assert body["bubble_up_at"] == "2030-01-01T10:00:00Z", body["bubble_up_at"]


async def test_reading_list_is_bubbled_derived_from_server_now(
    session, user_id, logged_in_client
) -> None:
    """is_bubbled in the reading-list response reflects bubble_up_at > now."""
    from datetime import UTC, datetime, timedelta

    future = datetime.now(UTC) + timedelta(days=2)
    past = datetime.now(UTC) - timedelta(hours=1)
    await _seed_card(
        session, user_id, source_id="future", track="reading_list", bubble_up_at=future
    )
    await _seed_card(session, user_id, source_id="past", track="reading_list", bubble_up_at=past)
    await _seed_card(session, user_id, source_id="none", track="reading_list", bubble_up_at=None)
    r = await logged_in_client.get("/api/cards/reading-list")
    assert r.status_code == 200
    by_source = {c["source_id"]: c for c in r.json()["items"]}
    assert by_source["future"]["is_bubbled"] is True
    assert by_source["past"]["is_bubbled"] is False
    assert by_source["none"]["is_bubbled"] is False


async def test_update_notes(session, user_id, logged_in_client) -> None:
    card = await _seed_card(session, user_id)
    r = await logged_in_client.put(
        f"/api/cards/{card.id}/notes", json={"notes": "# Todo\n\n- [ ] check X"}
    )
    assert r.status_code == 200
    assert r.json()["notes"] == "# Todo\n\n- [ ] check X"
    # Sending empty clears notes.
    r = await logged_in_client.put(f"/api/cards/{card.id}/notes", json={"notes": ""})
    assert r.json()["notes"] == ""


async def test_patch_card_to_completed_clears_bubble(session, user_id, logged_in_client) -> None:
    from datetime import UTC, datetime, timedelta

    card = await _seed_card(
        session,
        user_id,
        bubble_up_at=datetime.now(UTC) + timedelta(hours=2),
    )
    now = datetime.now(UTC).isoformat()
    r = await logged_in_client.patch(f"/api/cards/{card.id}", json={"completed_at": now})
    body = r.json()
    assert body["completed_at"] is not None
    assert body["bubble_up_at"] is None


async def test_mark_viewed_sets_timestamp_once(session, user_id, logged_in_client) -> None:
    card = await _seed_card(session, user_id)
    r1 = await logged_in_client.post(f"/api/cards/{card.id}/mark-viewed")
    first_viewed = r1.json()["viewed_at"]
    assert first_viewed is not None

    r2 = await logged_in_client.post(f"/api/cards/{card.id}/mark-viewed")
    assert r2.json()["viewed_at"] == first_viewed


async def test_list_cards_filter_by_stage_voltooid(session, user_id, logged_in_client) -> None:
    from datetime import UTC, datetime

    now = datetime.now(UTC)
    await _seed_card(session, user_id, source_id="a")
    await _seed_card(session, user_id, source_id="b", completed_at=now, position=100)
    r = await logged_in_client.get("/api/cards?stage=voltooid")
    body = r.json()
    assert body["total"] == 1
    assert body["items"][0]["source_id"] == "b"


async def test_list_cards_excludes_reading_list(session, user_id, logged_in_client) -> None:
    """Board default hides reading_list cards - they belong on /reading-list."""
    await _seed_card(session, user_id, source_id="a", track="inbox")
    await _seed_card(session, user_id, source_id="b", track="reading_list")
    r = await logged_in_client.get("/api/cards")
    body = r.json()
    assert body["total"] == 1
    assert body["items"][0]["source_id"] == "a"


async def test_reading_list_endpoint_returns_only_reading_list(
    session, user_id, logged_in_client
) -> None:
    await _seed_card(session, user_id, source_id="a", track="inbox")
    await _seed_card(session, user_id, source_id="b", track="reading_list")
    await _seed_card(session, user_id, source_id="c", track="reading_list")
    r = await logged_in_client.get("/api/cards/reading-list")
    assert r.status_code == 200
    body = r.json()
    assert body["total"] == 2
    assert {item["source_id"] for item in body["items"]} == {"b", "c"}


async def test_reading_list_filter_unread_and_read(session, user_id, logged_in_client) -> None:
    from datetime import UTC, datetime

    await _seed_card(session, user_id, source_id="unread", track="reading_list")
    await _seed_card(
        session,
        user_id,
        source_id="read",
        track="reading_list",
        completed_at=datetime.now(UTC),
    )
    r_unread = await logged_in_client.get("/api/cards/reading-list?read=unread")
    assert [c["source_id"] for c in r_unread.json()["items"]] == ["unread"]
    r_read = await logged_in_client.get("/api/cards/reading-list?read=read")
    assert [c["source_id"] for c in r_read.json()["items"]] == ["read"]


async def test_patch_to_reading_list_clears_modifiers(session, user_id, logged_in_client) -> None:
    """Moving to reading_list clears started_at and bubble."""
    from datetime import UTC, datetime, timedelta

    card = await _seed_card(
        session,
        user_id,
        started_at=datetime.now(UTC),
        bubble_up_at=datetime.now(UTC) + timedelta(hours=2),
    )
    r = await logged_in_client.patch(f"/api/cards/{card.id}", json={"track": "reading_list"})
    body = r.json()
    assert body["track"] == "reading_list"
    assert body["started_at"] is None
    assert body["bubble_up_at"] is None


async def test_patch_completed_set_and_clear(session, user_id, logged_in_client) -> None:
    from datetime import UTC, datetime

    card = await _seed_card(session, user_id, track="reading_list")
    now = datetime.now(UTC).isoformat()
    r = await logged_in_client.patch(f"/api/cards/{card.id}", json={"completed_at": now})
    assert r.status_code == 200
    assert r.json()["completed_at"] is not None
    # Null -> mark as unread.
    r = await logged_in_client.patch(f"/api/cards/{card.id}", json={"completed_at": None})
    assert r.json()["completed_at"] is None


async def test_patch_from_reading_list_to_inbox_clears_completed(
    session, user_id, logged_in_client
) -> None:
    """Card back to inbox -> completed_at is cleared (fresh start)."""
    from datetime import UTC, datetime

    card = await _seed_card(session, user_id, track="reading_list", completed_at=datetime.now(UTC))
    r = await logged_in_client.patch(f"/api/cards/{card.id}", json={"track": "inbox"})
    body = r.json()
    assert body["track"] == "inbox"
    assert body["completed_at"] is None


async def test_mark_read_on_mm_reading_list_queues_cleanup(
    session, user_id, logged_in_client
) -> None:
    """Marking an MM reading-list card as read triggers cleanup_status=pending."""
    from datetime import UTC, datetime

    card = await _seed_card(session, user_id, source="mattermost", track="reading_list")
    assert card.cleanup_status == "not_applicable"

    r = await logged_in_client.patch(
        f"/api/cards/{card.id}",
        json={"completed_at": datetime.now(UTC).isoformat()},
    )
    assert r.status_code == 200
    body = r.json()
    assert body["completed_at"] is not None
    assert body["cleanup_status"] == "pending"


async def test_retry_cleanup_resets_failed_state(session, user_id, logged_in_client) -> None:
    """POST /cards/{id}/retry-cleanup resets the retry counter so the
    next sync cycle picks the card up again."""
    from datetime import UTC, datetime

    card = await _seed_card(
        session,
        user_id,
        source="mattermost",
        track="inbox",
        completed_at=datetime.now(UTC),
        cleanup_status="failed",
        cleanup_attempts=3,
        cleanup_last_error="kapot",
        cleanup_last_attempt_at=datetime.now(UTC),
    )
    r = await logged_in_client.post(f"/api/cards/{card.id}/retry-cleanup")
    assert r.status_code == 200
    body = r.json()
    assert body["cleanup_status"] == "pending"
    assert body["cleanup_attempts"] == 0
    assert body["cleanup_last_error"] is None
    assert body["cleanup_last_attempt_at"] is None


async def test_patch_to_completed_sets_cleanup_scheduled_at(
    session, user_id, logged_in_client
) -> None:
    """completed_at on an MM inbox card schedules cleanup with the 10s undo window."""
    from datetime import UTC, datetime

    card = await _seed_card(session, user_id, source="mattermost", track="inbox")
    before = datetime.now(UTC)
    now = datetime.now(UTC).isoformat()
    r = await logged_in_client.patch(f"/api/cards/{card.id}", json={"completed_at": now})
    assert r.status_code == 200
    body = r.json()
    assert body["cleanup_status"] == "pending"
    assert body["cleanup_scheduled_at"] is not None
    scheduled = datetime.fromisoformat(body["cleanup_scheduled_at"])
    delta = (scheduled - before).total_seconds()
    assert 5 <= delta <= 30


async def test_cancel_cleanup_during_window_restores_state(
    session, user_id, logged_in_client
) -> None:
    """Cancel during the undo window: state restored, cleanup wiped."""
    from datetime import UTC, datetime

    card = await _seed_card(
        session, user_id, source="mattermost", track="inbox", started_at=datetime.now(UTC)
    )
    now = datetime.now(UTC).isoformat()
    r1 = await logged_in_client.patch(f"/api/cards/{card.id}", json={"completed_at": now})
    assert r1.status_code == 200
    assert r1.json()["completed_at"] is not None

    r2 = await logged_in_client.post(f"/api/cards/{card.id}/cancel-cleanup")
    assert r2.status_code == 200
    body = r2.json()
    assert body["completed_at"] is None
    assert body["started_at"] is not None
    assert body["cleanup_status"] == "not_applicable"
    assert body["cleanup_scheduled_at"] is None


async def test_cancel_cleanup_after_window_returns_410(session, user_id, logged_in_client) -> None:
    """Window expired = scheduled_at <= now() while still pending. Returns 410."""
    from datetime import UTC, datetime, timedelta

    card = await _seed_card(
        session,
        user_id,
        source="mattermost",
        track="inbox",
        completed_at=datetime.now(UTC),
        cleanup_status="pending",
        cleanup_scheduled_at=datetime.now(UTC) - timedelta(seconds=1),
    )
    r = await logged_in_client.post(f"/api/cards/{card.id}/cancel-cleanup")
    assert r.status_code == 410


async def test_cancel_cleanup_when_running_returns_410(session, user_id, logged_in_client) -> None:
    """Tick-loop already started: cleanup_status='running' = unsave is in flight."""
    from datetime import UTC, datetime

    card = await _seed_card(
        session,
        user_id,
        source="mattermost",
        track="inbox",
        completed_at=datetime.now(UTC),
        cleanup_status="running",
    )
    r = await logged_in_client.post(f"/api/cards/{card.id}/cancel-cleanup")
    assert r.status_code == 410


async def test_cancel_cleanup_unknown_card_returns_404(logged_in_client) -> None:
    r = await logged_in_client.post(f"/api/cards/{uuid.uuid4()}/cancel-cleanup")
    assert r.status_code == 404


async def test_cancel_cleanup_for_reading_list_marked_read(
    session, user_id, logged_in_client
) -> None:
    """Mark-read on reading-list -> 10s window -> cancel = back to unread."""
    from datetime import UTC, datetime

    card = await _seed_card(session, user_id, source="mattermost", track="reading_list")
    now = datetime.now(UTC).isoformat()
    r1 = await logged_in_client.patch(f"/api/cards/{card.id}", json={"completed_at": now})
    assert r1.status_code == 200
    assert r1.json()["cleanup_status"] == "pending"

    r2 = await logged_in_client.post(f"/api/cards/{card.id}/cancel-cleanup")
    assert r2.status_code == 200
    body = r2.json()
    assert body["track"] == "reading_list"
    assert body["completed_at"] is None
    assert body["cleanup_status"] == "not_applicable"


async def test_move_out_of_completed_clears_scheduled(session, user_id, logged_in_client) -> None:
    """Moving card back from completed clears cleanup_scheduled_at."""
    from datetime import UTC, datetime

    card = await _seed_card(
        session, user_id, source="mattermost", track="inbox", started_at=datetime.now(UTC)
    )
    now = datetime.now(UTC).isoformat()
    r1 = await logged_in_client.patch(f"/api/cards/{card.id}", json={"completed_at": now})
    assert r1.json()["cleanup_scheduled_at"] is not None

    r2 = await logged_in_client.patch(f"/api/cards/{card.id}", json={"completed_at": None})
    body = r2.json()
    assert body["completed_at"] is None
    assert body["cleanup_scheduled_at"] is None
    assert body["cleanup_status"] == "not_applicable"


async def test_read_card_returns_the_card(session, user_id, logged_in_client) -> None:
    card = await _seed_card(session, user_id, source_id="single")
    r = await logged_in_client.get(f"/api/cards/{card.id}")
    assert r.status_code == 200
    assert r.json()["id"] == str(card.id)
    assert r.json()["source_id"] == "single"


async def test_read_card_404_for_unknown_id(logged_in_client) -> None:
    r = await logged_in_client.get(f"/api/cards/{uuid.uuid4()}")
    assert r.status_code == 404


async def test_read_card_404_for_another_users_card(session, user_id, logged_in_client) -> None:
    """Ownership is a 404, not a 403: the caller learns nothing about the card."""
    from waggle.models import User

    other = User(oidc_sub="sub-other-read-card", email="other-read@example.com", terms_version=1)
    session.add(other)
    await session.flush()
    card = await _seed_card(session, other.id, source_id="not-mine")

    r = await logged_in_client.get(f"/api/cards/{card.id}")
    assert r.status_code == 404


async def test_read_card_finds_a_completed_card_the_list_omits(
    session, user_id, logged_in_client
) -> None:
    """GET /api/cards returns only the 50 most recent completed cards, while the
    overview pages link to noted cards of any age."""
    from datetime import UTC, datetime, timedelta

    base = datetime.now(UTC) - timedelta(days=400)
    oldest = await _seed_card(
        session, user_id, source_id="done-oldest", completed_at=base, notes="bewaren"
    )
    for i in range(50):
        await _seed_card(
            session,
            user_id,
            source_id=f"done-{i}",
            completed_at=base + timedelta(days=i + 1),
        )

    listed = await logged_in_client.get("/api/cards")
    assert oldest.id not in {c["id"] for c in listed.json()["items"]}

    r = await logged_in_client.get(f"/api/cards/{oldest.id}")
    assert r.status_code == 200
    assert r.json()["id"] == str(oldest.id)


async def test_card_id_serialises_as_a_plain_uuid_string(
    session, user_id, logged_in_client
) -> None:
    """The column and the Python type changed; the wire format must not."""
    import re

    await _seed_card(session, user_id, source_id="wire-format")
    r = await logged_in_client.get("/api/cards")
    assert r.status_code == 200
    card_id = r.json()["items"][0]["id"]
    assert isinstance(card_id, str)
    assert re.fullmatch(r"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}", card_id)
