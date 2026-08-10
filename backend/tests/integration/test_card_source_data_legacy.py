"""Every source_data shape an existing installation can hold must still read.

CardRead validates inside a list comprehension and no ValidationError handler
is registered, so a row the model rejects does not degrade one card: it 500s
the whole list, and the user's own export with it.
"""

import uuid
from datetime import UTC, datetime

import pytest
from sqlalchemy import select

from waggle.integrations.mattermost import MMChannel, MMFile, MMPost
from waggle.models import Card, SettingsRow
from waggle.services.sync_service import _mm_card_source_data


def _sync_shape() -> dict:
    return _mm_card_source_data(
        MMPost(
            id="post-abc",
            channel_id="ch-1",
            user_id="user-1",
            message="hallo",
            create_at_ms=1_700_000_000_000,
            root_id=None,
            files=[MMFile(id="f1", name="a.png", mime_type="image/png", kind="image")],
            reply_count=3,
            update_at_ms=1_700_000_001_000,
        ),
        MMChannel(id="ch-1", name="dev", display_name="Dev", team_id="t-1", type="O"),
        "team",
        "sam",
        "Sam",
        "https://chat.example/team/pl/post-abc",
        1_600_000_000_000,
    )


def _legacy_sync_shape() -> dict:
    """What sync wrote before a2f2690 added author_avatar_version."""
    data = _sync_shape()
    del data["author_avatar_version"]
    return data


def _dev_seed_shape() -> dict:
    from devtools.dev_seed import _mm_source_data

    return _mm_source_data(
        1,
        "dev",
        "Dev",
        {"id": "user-1", "username": "sam", "display_name": "Sam"},
        "hallo",
    )


def _dm_shape() -> dict:
    """A DM has no team, so team_name and permalink are empty, not absent."""
    return _sync_shape() | {"team_name": "", "permalink": ""}


SHAPES = {
    "sync": _sync_shape,
    "sync_before_avatar_version": _legacy_sync_shape,
    "dev_seed": _dev_seed_shape,
    "dm_without_team": _dm_shape,
    "imported_empty": dict,
    "auto_completed": lambda: _sync_shape() | {"auto_done_reason": "externally_unsaved"},
}


async def _seed(session, user_id, source_data: dict) -> Card:
    now = datetime.now(UTC)
    card = Card(
        user_id=user_id,
        source="mattermost",
        source_id="post-abc",
        track="inbox",
        position=100,
        source_data=source_data,
        created_at=now,
        updated_at=now,
    )
    session.add(card)
    session.add(SettingsRow(user_id=user_id))
    await session.commit()
    return card


@pytest.mark.parametrize("shape", list(SHAPES))
async def test_legacy_source_data_reads_back(shape, session, user_id, logged_in_client) -> None:
    original = SHAPES[shape]()
    card = await _seed(session, user_id, original)

    listed = await logged_in_client.get("/api/cards")
    assert listed.status_code == 200
    detail = await logged_in_client.get(f"/api/cards/{card.id}")
    assert detail.status_code == 200
    export = await logged_in_client.post("/api/me/export", json={"encrypt": False})
    assert export.status_code == 200

    from_list = listed.json()["items"][0]["source_data"]
    from_detail = detail.json()["source_data"]
    from_export = export.json()["bundle"]["data"]["cards"][0]["source_data"]
    assert from_list == from_detail == from_export

    # Present values survive; absent ones are repaired, never dropped.
    for key, value in original.items():
        assert from_list[key] == value
    assert isinstance(from_list["author_avatar_version"], int)
    assert isinstance(from_list["reply_count"], int)
    assert isinstance(from_list["attachments"], list)


async def test_empty_source_data_gets_readable_defaults(session, user_id, logged_in_client) -> None:
    card = await _seed(session, user_id, {})
    r = await logged_in_client.get(f"/api/cards/{card.id}")
    assert r.status_code == 200
    sd = r.json()["source_data"]
    assert sd["author_avatar_version"] == 0
    assert sd["reply_count"] == 0
    assert sd["update_at_ms"] == 0
    assert sd["thread_root_id"] is None
    assert sd["auto_done_reason"] is None
    assert sd["message"] == ""
    assert sd["attachments"] == []


async def test_unknown_keys_survive_the_round_trip(session, user_id, logged_in_client) -> None:
    card = await _seed(session, user_id, {"message": "hoi", "from_a_future_build": [1, 2]})
    r = await logged_in_client.get(f"/api/cards/{card.id}")
    assert r.status_code == 200
    assert r.json()["source_data"]["from_a_future_build"] == [1, 2]


async def test_attachment_without_optional_metadata_reads_back(
    session, user_id, logged_in_client
) -> None:
    card = await _seed(
        session,
        user_id,
        {"attachments": [{"id": "f1", "name": "a.bin", "mime_type": "application/octet-stream"}]},
    )
    r = await logged_in_client.get(f"/api/cards/{card.id}")
    assert r.status_code == 200
    attachment = r.json()["source_data"]["attachments"][0]
    assert attachment["width"] is None
    assert attachment["height"] is None
    assert attachment["size"] is None
    assert attachment["kind"] == "other"


def _bundle_with_source_data(source_data: dict) -> dict:
    now = datetime.now(UTC).isoformat()
    return {
        "format_version": 1,
        "exported_at": now,
        "data": {
            "cards": [
                {
                    "id": str(uuid.uuid4()),
                    "source": "mattermost",
                    "source_id": "post-imported",
                    "track": "inbox",
                    "position": 100,
                    "source_data": source_data,
                    "notes": "",
                    "created_at": now,
                    "updated_at": now,
                }
            ],
            "settings": {
                "sync_interval_seconds": 600,
                "theme": "dark",
                "open_links_in_desktop_app": False,
            },
        },
    }


async def test_import_of_a_legacy_bundle_stores_a_readable_card(
    session, user_id, logged_in_client
) -> None:
    session.add(SettingsRow(user_id=user_id))
    await session.commit()

    r = await logged_in_client.post(
        "/api/me/import",
        json={"mode": "merge", "bundle": _bundle_with_source_data(_legacy_sync_shape())},
    )
    assert r.status_code == 200

    stored = (await session.execute(select(Card))).scalars().one()
    assert stored.source_data["author_avatar_version"] == 0
    assert stored.source_data["post_id"] == "post-abc"

    listed = await logged_in_client.get("/api/cards")
    assert listed.status_code == 200


async def test_import_rejects_a_source_data_the_read_path_could_not_serialise(
    session, user_id, logged_in_client
) -> None:
    session.add(SettingsRow(user_id=user_id))
    await session.commit()

    r = await logged_in_client.post(
        "/api/me/import",
        json={"mode": "merge", "bundle": _bundle_with_source_data({"message": 123})},
    )
    assert r.status_code == 400
    assert (await session.execute(select(Card))).scalars().first() is None
