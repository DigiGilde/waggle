"""Unit tests for the retention sweep queries.

Time is supplied as an explicit `now` rather than frozen: there is no
freezegun in the dev dependencies, and an injected clock keeps these tests
off relative time entirely.
"""

from datetime import UTC, datetime, timedelta

import pytest

from waggle.models import Card, OutgoingPost
from waggle.models.outgoing_post import OutgoingState

NOW = datetime(2026, 7, 25, 12, 0, tzinfo=UTC)


async def _make_card(session, user_id: str, source_id: str = "p-ret", **kwargs) -> Card:
    card = Card(
        user_id=user_id,
        source="mattermost",
        source_id=source_id,
        track="inbox",
        position=100,
        source_data={},
        **kwargs,
    )
    session.add(card)
    await session.flush()
    return card


async def _make_post(session, user_id: str, card, *, state: str, age_days: int, files=None):
    op = OutgoingPost(
        user_id=user_id,
        card_id=card.id,
        state=state,
        content="msg",
        files=files or [],
    )
    session.add(op)
    await session.flush()
    # updated_at has onupdate=utcnow, so set it after the insert has landed.
    op.updated_at = NOW - timedelta(days=age_days)
    await session.flush()
    return op


async def _seed_extra_user(session, sub: str = "other-sub") -> str:
    """Insert an additional User row and return its id."""
    from waggle.models import User

    user = User(oidc_sub=sub, email=f"{sub}@example.com")
    session.add(user)
    await session.flush()
    return user.id


@pytest.mark.asyncio
async def test_purges_terminal_posts_past_the_cutoff(session, user_id) -> None:
    from waggle.services import retention_service

    card = await _make_card(session, user_id)
    await _make_post(session, user_id, card, state=OutgoingState.SENT, age_days=100)

    count, refs = await retention_service.purge_finished_posts(session, user_id, 90, NOW)

    assert count == 1
    assert refs == set()


@pytest.mark.asyncio
async def test_spares_a_terminal_post_inside_the_cutoff(session, user_id) -> None:
    from waggle.services import retention_service

    card = await _make_card(session, user_id)
    await _make_post(session, user_id, card, state=OutgoingState.CANCELLED, age_days=89)

    count, _ = await retention_service.purge_finished_posts(session, user_id, 90, NOW)

    assert count == 0


@pytest.mark.asyncio
async def test_spares_a_terminal_post_exactly_at_the_cutoff(session, user_id) -> None:
    """Exactly `days` old is not yet "older than" the cutoff."""
    from waggle.services import retention_service

    card = await _make_card(session, user_id)
    await _make_post(session, user_id, card, state=OutgoingState.CANCELLED, age_days=90)

    count, _ = await retention_service.purge_finished_posts(session, user_id, 90, NOW)

    assert count == 0


@pytest.mark.asyncio
async def test_never_purges_a_draft_however_old(session, user_id) -> None:
    from waggle.services import retention_service

    card = await _make_card(session, user_id)
    await _make_post(session, user_id, card, state=OutgoingState.DRAFT, age_days=4000)

    count, _ = await retention_service.purge_finished_posts(session, user_id, 30, NOW)

    assert count == 0


@pytest.mark.asyncio
async def test_returns_the_refs_of_purged_posts(session, user_id) -> None:
    from waggle.services import retention_service

    card = await _make_card(session, user_id)
    await _make_post(
        session,
        user_id,
        card,
        state=OutgoingState.FAILED,
        age_days=100,
        files=[{"ref": "abc", "name": "a.txt", "mime": "text/plain", "size": 1}],
    )

    _, refs = await retention_service.purge_finished_posts(session, user_id, 90, NOW)

    assert refs == {"abc"}


@pytest.mark.asyncio
async def test_never_purges_another_users_finished_post(session, user_id) -> None:
    """A sweep runs per user; another tenant's row is not this sweep's to delete."""
    from waggle.services import retention_service

    other_user_id = await _seed_extra_user(session, "other-1")
    card = await _make_card(session, other_user_id, source_id="p-theirs")
    await _make_post(
        session,
        other_user_id,
        card,
        state=OutgoingState.SENT,
        age_days=100,
        files=[{"ref": "theirs", "name": "t.txt", "mime": "text/plain", "size": 1}],
    )

    count, refs = await retention_service.purge_finished_posts(session, user_id, 90, NOW)

    assert count == 0
    assert refs == set()


@pytest.mark.asyncio
async def test_purges_an_old_completed_card(session, user_id) -> None:
    from waggle.services import retention_service

    await _make_card(session, user_id, completed_at=NOW - timedelta(days=100))

    count, refs = await retention_service.purge_completed_cards(session, user_id, 90, NOW)

    assert count == 1
    assert refs == set()


@pytest.mark.asyncio
async def test_spares_a_completed_card_inside_the_cutoff(session, user_id) -> None:
    from waggle.services import retention_service

    await _make_card(session, user_id, completed_at=NOW - timedelta(days=89))

    count, _ = await retention_service.purge_completed_cards(session, user_id, 90, NOW)

    assert count == 0


@pytest.mark.asyncio
async def test_spares_a_completed_card_exactly_at_the_cutoff(session, user_id) -> None:
    """Exactly `days` old is not yet "older than" the cutoff."""
    from waggle.services import retention_service

    await _make_card(session, user_id, completed_at=NOW - timedelta(days=90))

    count, _ = await retention_service.purge_completed_cards(session, user_id, 90, NOW)

    assert count == 0


@pytest.mark.asyncio
async def test_spares_a_completed_card_with_a_note(session, user_id) -> None:
    from waggle.services import retention_service

    await _make_card(
        session, user_id, completed_at=NOW - timedelta(days=100), notes="niet weggooien"
    )

    count, _ = await retention_service.purge_completed_cards(session, user_id, 90, NOW)

    assert count == 0


@pytest.mark.asyncio
async def test_whitespace_only_note_does_not_save_a_card(session, user_id) -> None:
    from waggle.services import retention_service

    await _make_card(session, user_id, completed_at=NOW - timedelta(days=100), notes="   \n  ")

    count, _ = await retention_service.purge_completed_cards(session, user_id, 90, NOW)

    assert count == 1


@pytest.mark.asyncio
async def test_spares_a_card_that_still_owes_mattermost_an_unsave(session, user_id) -> None:
    """cleanup_status pending/running/failed means the MM unsave has not landed.
    Deleting the card would drop that obligation silently."""
    from waggle.services import retention_service

    for i, status in enumerate(("pending", "running", "failed")):
        await _make_card(
            session,
            user_id,
            source_id=f"p-owe-{i}",
            completed_at=NOW - timedelta(days=100),
            cleanup_status=status,
        )

    count, _ = await retention_service.purge_completed_cards(session, user_id, 90, NOW)

    assert count == 0


@pytest.mark.asyncio
async def test_purges_a_card_with_a_settled_succeeded_cleanup(session, user_id) -> None:
    """ "succeeded" is settled too, not just the "not_applicable" default."""
    from waggle.services import retention_service

    await _make_card(
        session,
        user_id,
        completed_at=NOW - timedelta(days=100),
        cleanup_status="succeeded",
    )

    count, _ = await retention_service.purge_completed_cards(session, user_id, 90, NOW)

    assert count == 1


@pytest.mark.asyncio
async def test_spares_a_card_that_is_not_completed(session, user_id) -> None:
    from waggle.services import retention_service

    await _make_card(session, user_id)

    count, _ = await retention_service.purge_completed_cards(session, user_id, 90, NOW)

    assert count == 0


@pytest.mark.asyncio
async def test_collects_refs_of_posts_cascading_with_the_card(session, user_id) -> None:
    """The FK cascade removes the rows but not their bytes, so the refs have to
    be gathered before the card goes."""
    from waggle.services import retention_service

    card = await _make_card(session, user_id, completed_at=NOW - timedelta(days=100))
    await _make_post(
        session,
        user_id,
        card,
        state=OutgoingState.SENT,
        age_days=1,
        files=[{"ref": "casc", "name": "c.txt", "mime": "text/plain", "size": 1}],
    )

    count, refs = await retention_service.purge_completed_cards(session, user_id, 90, NOW)

    assert count == 1
    assert refs == {"casc"}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "state", [OutgoingState.DRAFT, OutgoingState.SCHEDULED, OutgoingState.SENDING]
)
async def test_spares_a_completed_card_carrying_a_live_outgoing_post(
    session, user_id, state
) -> None:
    """The cascade would take the live row with the card, and reporting its refs
    as freed would delete bytes the row still needs off disk."""
    from waggle.services import retention_service

    card = await _make_card(session, user_id, completed_at=NOW - timedelta(days=100))
    await _make_post(
        session,
        user_id,
        card,
        state=state,
        age_days=4000,
        files=[{"ref": "live", "name": "l.txt", "mime": "text/plain", "size": 1}],
    )

    count, refs = await retention_service.purge_completed_cards(session, user_id, 90, NOW)

    assert count == 0
    assert refs == set()


@pytest.mark.asyncio
async def test_a_live_post_spares_the_card_but_not_its_terminal_siblings_refs(
    session, user_id
) -> None:
    """Sparing is per card: the terminal sibling's ref must not leak out either,
    because its row survives along with the card."""
    from waggle.services import retention_service

    card = await _make_card(session, user_id, completed_at=NOW - timedelta(days=100))
    await _make_post(
        session,
        user_id,
        card,
        state=OutgoingState.DRAFT,
        age_days=4000,
        files=[{"ref": "live", "name": "l.txt", "mime": "text/plain", "size": 1}],
    )
    await _make_post(
        session,
        user_id,
        card,
        state=OutgoingState.SENT,
        age_days=100,
        files=[{"ref": "gone", "name": "g.txt", "mime": "text/plain", "size": 1}],
    )

    count, refs = await retention_service.purge_completed_cards(session, user_id, 90, NOW)

    assert count == 0
    assert refs == set()


@pytest.mark.asyncio
async def test_never_purges_another_users_completed_card(session, user_id) -> None:
    """A sweep runs per user; another tenant's card is not this sweep's to delete."""
    from waggle.services import retention_service

    other_user_id = await _seed_extra_user(session, "other-2")
    card = await _make_card(
        session,
        other_user_id,
        source_id="p-theirs",
        completed_at=NOW - timedelta(days=100),
    )
    await _make_post(
        session,
        other_user_id,
        card,
        state=OutgoingState.SENT,
        age_days=100,
        files=[{"ref": "theirs", "name": "t.txt", "mime": "text/plain", "size": 1}],
    )

    count, refs = await retention_service.purge_completed_cards(session, user_id, 90, NOW)

    assert count == 0
    assert refs == set()
