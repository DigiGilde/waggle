"""Identifiers are UUID objects, not strings that look like them."""

import uuid


async def test_a_created_card_has_a_uuid_id(session, user_id):
    from waggle.models import Card

    card = Card(user_id=user_id, source="mattermost", source_id="p1")
    session.add(card)
    await session.flush()

    assert isinstance(card.id, uuid.UUID)
    assert isinstance(card.user_id, uuid.UUID)


def test_the_user_id_fixture_is_a_uuid(user_id):
    assert isinstance(user_id, uuid.UUID)
