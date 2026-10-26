"""Integration tests for the concepts of Postvak replies: /api/mm/reply-drafts.

A reply typed in the Postvak used to live in the browser only, so marking the
message read took it out of sight for good. It is now a card-less draft row
carrying its thread, addressed by its own id, which is what these tests pin
down: several may exist for one thread, they are listed in Concepten, and the
new-message routes that would post one outside its thread never reach it.
"""

from __future__ import annotations

import os
import uuid
from typing import Any

import pytest
from sqlalchemy import select

from waggle.config import get_settings
from waggle.crypto import encrypt_token
from waggle.models import Card, ConnectedAccount, OutgoingPost, User
from waggle.models.outgoing_post import OutgoingState
from waggle.services import outgoing_files
from waggle.services import outgoing_post_service as ops


def _id(prefix: str) -> str:
    return (prefix + "0" * 26)[:26]


CHANNEL = _id("chan")
ROOT = _id("root")
OTHER_ROOT = _id("otherroot")


@pytest.fixture(autouse=True)
def _isolated_data_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("WAGGLE_DATA_DIR", str(tmp_path))
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


async def _seed_account(session, user_id: uuid.UUID) -> uuid.UUID:
    acct = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url="https://chat.example.com",
        token_encrypted=encrypt_token("placeholder-token-12345", os.environ["WAGGLE_SECRET_KEY"]),
        status="ok",
        meta={},
    )
    session.add(acct)
    await session.flush()
    return acct.id


def _create_body(account_id: uuid.UUID, **over: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "account_id": str(account_id),
        "channel_id": CHANNEL,
        "root_id": ROOT,
        "content": "bijna klaar",
        "channel_type": "O",
        "channel_display_name": "Ontwikkeling",
        "team_display_name": "Dev",
    }
    body.update(over)
    return body


async def _create(client, account_id: uuid.UUID, **over: Any) -> dict[str, Any]:
    r = await client.post("/api/mm/reply-drafts", json=_create_body(account_id, **over))
    assert r.status_code == 201, r.text
    return r.json()


async def _drafts(session, user_id: uuid.UUID) -> list[OutgoingPost]:
    rows = await session.execute(
        select(OutgoingPost).where(
            OutgoingPost.user_id == user_id, OutgoingPost.state == OutgoingState.DRAFT
        )
    )
    return list(rows.scalars().all())


async def test_a_created_concept_is_read_back_and_listed_in_concepten(
    logged_in_client, session, user_id
):
    acct = await _seed_account(session, user_id)

    created = await _create(logged_in_client, acct)

    got = await logged_in_client.get(f"/api/mm/reply-drafts/{created['id']}")
    assert got.status_code == 200
    assert got.json()["content"] == "bijna klaar"
    listed = (await logged_in_client.get("/api/drafts")).json()["items"]
    assert len(listed) == 1
    item = listed[0]
    assert item["card_id"] is None
    assert item["root_id"] == ROOT
    assert item["channel_id"] == CHANNEL
    assert item["account_id"] == str(acct)
    assert item["channel_display_name"] == "Ontwikkeling"
    assert item["team_display_name"] == "Dev"


async def test_a_thread_can_hold_several_concepts_listed_newest_first(
    logged_in_client, session, user_id
):
    acct = await _seed_account(session, user_id)
    first = await _create(logged_in_client, acct, content="eerste")
    second = await _create(logged_in_client, acct, content="tweede")
    await _create(logged_in_client, acct, root_id=OTHER_ROOT, content="andere draad")

    r = await logged_in_client.get(f"/api/mm/reply-drafts?account_id={acct}&root_id={ROOT}")

    assert r.status_code == 200
    assert [i["id"] for i in r.json()["items"]] == [second["id"], first["id"]]


async def test_updating_replaces_the_text_of_that_one_concept(logged_in_client, session, user_id):
    acct = await _seed_account(session, user_id)
    first = await _create(logged_in_client, acct, content="eerste")
    await _create(logged_in_client, acct, content="tweede")

    r = await logged_in_client.put(
        f"/api/mm/reply-drafts/{first['id']}", json={"content": "eerste, herschreven"}
    )

    assert r.status_code == 200, r.text
    rows = await _drafts(session, user_id)
    assert sorted(row.content for row in rows) == ["eerste, herschreven", "tweede"]


async def test_an_updated_concept_moves_to_the_top_of_its_thread(
    logged_in_client, session, user_id
):
    acct = await _seed_account(session, user_id)
    first = await _create(logged_in_client, acct, content="eerste")
    await _create(logged_in_client, acct, content="tweede")
    await logged_in_client.put(f"/api/mm/reply-drafts/{first['id']}", json={"content": "weer"})

    r = await logged_in_client.get(f"/api/mm/reply-drafts?account_id={acct}&root_id={ROOT}")

    assert r.json()["items"][0]["id"] == first["id"]


async def test_a_thread_without_concepts_lists_none(logged_in_client, session, user_id):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.get(f"/api/mm/reply-drafts?account_id={acct}&root_id={ROOT}")

    assert r.json()["items"] == []


async def test_a_concept_that_is_gone_is_not_found(logged_in_client, session, user_id):
    gone = uuid.uuid4()

    got = await logged_in_client.get(f"/api/mm/reply-drafts/{gone}")
    put = await logged_in_client.put(f"/api/mm/reply-drafts/{gone}", json={"content": "x"})

    assert (got.status_code, put.status_code) == (404, 404)


async def test_deleting_removes_the_concept_and_is_idempotent(logged_in_client, session, user_id):
    acct = await _seed_account(session, user_id)
    created = await _create(logged_in_client, acct)

    first = await logged_in_client.delete(f"/api/mm/reply-drafts/{created['id']}")
    second = await logged_in_client.delete(f"/api/mm/reply-drafts/{created['id']}")

    assert (first.status_code, second.status_code) == (204, 204)
    assert await _drafts(session, user_id) == []


async def test_an_account_that_is_not_yours_is_refused(logged_in_client, session, user_id):
    r = await logged_in_client.post("/api/mm/reply-drafts", json=_create_body(uuid.uuid4()))

    assert r.status_code == 400
    assert await _drafts(session, user_id) == []


async def test_an_id_that_is_not_a_mattermost_id_is_rejected(logged_in_client, session, user_id):
    acct = await _seed_account(session, user_id)

    post = await logged_in_client.post(
        "/api/mm/reply-drafts", json=_create_body(acct, root_id="../x")
    )
    listed = await logged_in_client.get(f"/api/mm/reply-drafts?account_id={acct}&root_id=../x")

    assert (post.status_code, listed.status_code) == (422, 422)


async def test_another_users_concept_is_neither_listed_read_changed_nor_deleted(
    logged_in_client, session, user_id
):
    other = User(oidc_sub="someone-else", email="else@example.com")
    session.add(other)
    await session.flush()
    other_acct = await _seed_account(session, other.id)
    op = await ops.create_reply_draft(
        session,
        other.id,
        account_id=other_acct,
        channel_id=CHANNEL,
        root_id=ROOT,
        content="van een ander",
        file_refs=None,
        channel_type=None,
        channel_display_name=None,
        team_display_name=None,
    )
    await session.commit()

    listed = await logged_in_client.get(
        f"/api/mm/reply-drafts?account_id={other_acct}&root_id={ROOT}"
    )
    got = await logged_in_client.get(f"/api/mm/reply-drafts/{op.id}")
    put = await logged_in_client.put(f"/api/mm/reply-drafts/{op.id}", json={"content": "x"})
    deleted = await logged_in_client.delete(f"/api/mm/reply-drafts/{op.id}")

    assert listed.json()["items"] == []
    assert (got.status_code, put.status_code, deleted.status_code) == (404, 404, 204)
    assert [row.content for row in await _drafts(session, other.id)] == ["van een ander"]


async def test_the_reply_routes_do_not_reach_other_drafts(logged_in_client, session, user_id):
    """A new-message concept or a card's concept is not a Postvak reply: opened
    through these routes it would be answered into a thread it never had."""
    acct = await _seed_account(session, user_id)
    new_message = await ops.create_new_message_draft(
        session,
        user_id,
        content="nieuw bericht",
        file_refs=None,
        account_id=acct,
        channel_id=CHANNEL,
        channel_type=None,
        channel_display_name=None,
        team_display_name=None,
        dm_user_id=None,
        dm_display_name=None,
    )
    card = Card(
        user_id=user_id,
        source="mattermost",
        source_id="post-1",
        track="todo",
        position=100,
        source_data={},
    )
    session.add(card)
    await session.flush()
    card_draft = await ops.upsert_draft(session, user_id, card.id, "kaartconcept", None)
    await session.commit()

    for draft_id in (new_message.id, card_draft.id):
        got = await logged_in_client.get(f"/api/mm/reply-drafts/{draft_id}")
        put = await logged_in_client.put(f"/api/mm/reply-drafts/{draft_id}", json={"content": "x"})
        assert (got.status_code, put.status_code) == (404, 404)


async def test_the_new_message_routes_do_not_reach_a_reply_concept(
    logged_in_client, session, user_id
):
    """Opened as a new message, the concept would be sent at channel level,
    outside the thread it answers."""
    acct = await _seed_account(session, user_id)
    created = await _create(logged_in_client, acct)

    got = await logged_in_client.get(f"/api/new-message-draft/{created['id']}")
    put = await logged_in_client.put(
        f"/api/new-message-draft/{created['id']}", json={"content": "overschreven"}
    )

    assert (got.status_code, put.status_code) == (404, 404)
    assert [row.content for row in await _drafts(session, user_id)] == ["bijna klaar"]


async def test_attachments_are_kept_replaced_and_released(logged_in_client, session, user_id):
    acct = await _seed_account(session, user_id)
    stored = outgoing_files.store_upload(
        user_id=user_id, filename="a.txt", content=b"hello", mime="text/plain"
    )

    created = await _create(logged_in_client, acct, file_refs=[stored.ref])
    url = f"/api/mm/reply-drafts/{created['id']}"
    kept = await logged_in_client.put(url, json={"content": "meer"})
    assert [f["ref"] for f in kept.json()["files"]] == [stored.ref]

    cleared = await logged_in_client.put(url, json={"content": "meer", "file_refs": []})
    assert cleared.json()["files"] == []
    with pytest.raises(outgoing_files.FileNotFoundLocalError):
        outgoing_files.stat_ref(stored.ref, user_id)


async def test_deleting_the_concept_releases_its_attachments(logged_in_client, session, user_id):
    acct = await _seed_account(session, user_id)
    stored = outgoing_files.store_upload(
        user_id=user_id, filename="a.txt", content=b"hello", mime="text/plain"
    )
    created = await _create(logged_in_client, acct, file_refs=[stored.ref])

    await logged_in_client.delete(f"/api/mm/reply-drafts/{created['id']}")

    with pytest.raises(outgoing_files.FileNotFoundLocalError):
        outgoing_files.stat_ref(stored.ref, user_id)


async def test_a_ref_that_is_not_yours_is_refused(logged_in_client, session, user_id):
    acct = await _seed_account(session, user_id)
    created = await _create(logged_in_client, acct)
    stored = outgoing_files.store_upload(
        user_id="someone-else", filename="x.txt", content=b"x", mime="text/plain"
    )

    post = await logged_in_client.post(
        "/api/mm/reply-drafts", json=_create_body(acct, file_refs=[stored.ref])
    )
    put = await logged_in_client.put(
        f"/api/mm/reply-drafts/{created['id']}",
        json={"content": "x", "file_refs": [stored.ref]},
    )

    assert (post.status_code, put.status_code) == (400, 400)
    assert "Deze bijlage is niet gevonden" in post.json()["detail"]
