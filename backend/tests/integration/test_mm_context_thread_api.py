"""Integration tests for /api/mm/context/{card_id}/thread/{post_id}."""

from __future__ import annotations

import uuid
from typing import Any

import pytest

from waggle.config import get_settings
from waggle.crypto import encrypt_token
from waggle.integrations.mattermost import MattermostTokenInvalidError, MMUser
from waggle.models import Card, ConnectedAccount

ROOT = "p-foreign-root"


async def _seed_mm_account(session, user_id: str) -> ConnectedAccount:
    secret = get_settings().secret_key.get_secret_value()
    account = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url="https://mm.example/api/v4",
        token_encrypted=encrypt_token("valid-mm-token", secret),
        meta={"user_id": "u-me"},
        status="ok",
    )
    session.add(account)
    await session.commit()
    return account


async def _seed_card(session, user_id: str, *, account_id: str | None, **sd: Any) -> Card:
    source_data = {
        "post_id": "p-anchor",
        "channel_id": "c1",
        "channel_display_name": "ontwikkeling",
        "message": "anchor",
    }
    source_data.update(sd)
    card = Card(
        user_id=user_id,
        account_id=account_id,
        source="mattermost",
        source_id="p-anchor",
        track="inbox",
        position=100,
        source_data=source_data,
    )
    session.add(card)
    await session.commit()
    return card


def _post(pid: str, create_at: int, *, root_id: str = "", channel_id: str = "c1") -> dict[str, Any]:
    return {
        "id": pid,
        "channel_id": channel_id,
        "user_id": "u-a",
        "message": pid,
        "create_at": create_at,
        "root_id": root_id,
        "metadata": {},
    }


def _patch_thread(monkeypatch, posts: list[dict[str, Any]]) -> None:
    from waggle.integrations import mattermost as mm_module

    async def fake_verify(self) -> MMUser:
        return MMUser(id="u-me", username="me", display_name="Me")

    async def fake_thread(self, post_id: str) -> dict[str, Any]:
        return {"order": [p["id"] for p in posts], "posts": {p["id"]: p for p in posts}}

    async def fake_users(self, user_ids: list[str]) -> dict[str, dict[str, Any]]:
        return {
            uid: {"id": uid, "username": uid, "first_name": "", "last_name": ""} for uid in user_ids
        }

    monkeypatch.setattr(mm_module.MattermostClient, "verify_token", fake_verify)
    monkeypatch.setattr(mm_module.MattermostClient, "get_thread", fake_thread)
    monkeypatch.setattr(mm_module.MattermostClient, "get_users_by_ids", fake_users)


@pytest.mark.asyncio
async def test_returns_the_thread_with_nothing_marked_as_saved(
    logged_in_client, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    _patch_thread(
        monkeypatch,
        [_post(ROOT, 1_000), _post("p-r1", 2_000, root_id=ROOT)],
    )

    r = await logged_in_client.get(f"/api/mm/context/{card.id}/thread/{ROOT}")

    assert r.status_code == 200, r.text
    body = r.json()
    assert [m["post_id"] for m in body["messages"]] == [ROOT, "p-r1"]
    assert body["root_post_id"] == ROOT
    assert body["saved_post_id"] == ""
    assert not any(m["is_saved"] for m in body["messages"])


@pytest.mark.asyncio
async def test_identity_lookup_failure_still_renders_the_thread(
    logged_in_client, session, user_id, monkeypatch
):
    from waggle.integrations import mattermost as mm_module

    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    _patch_thread(monkeypatch, [_post(ROOT, 1_000)])

    async def boom(self) -> MMUser:
        raise RuntimeError("who am i")

    monkeypatch.setattr(mm_module.MattermostClient, "verify_token", boom)

    r = await logged_in_client.get(f"/api/mm/context/{card.id}/thread/{ROOT}")

    assert r.status_code == 200, r.text
    assert r.json()["current_user"]["user_id"] == ""


@pytest.mark.asyncio
async def test_rejects_a_thread_from_another_channel(
    logged_in_client, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    _patch_thread(monkeypatch, [_post(ROOT, 1_000, channel_id="c2")])

    r = await logged_in_client.get(f"/api/mm/context/{card.id}/thread/{ROOT}")

    assert r.status_code == 400
    assert "channel" in r.json()["detail"]


@pytest.mark.asyncio
async def test_a_thread_with_no_posts_is_a_404(logged_in_client, session, user_id, monkeypatch):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    _patch_thread(monkeypatch, [])

    r = await logged_in_client.get(f"/api/mm/context/{card.id}/thread/{ROOT}")

    assert r.status_code == 404


@pytest.mark.asyncio
async def test_unknown_card_is_a_404(logged_in_client, monkeypatch):
    _patch_thread(monkeypatch, [_post(ROOT, 1_000)])

    r = await logged_in_client.get(f"/api/mm/context/{uuid.uuid4()}/thread/{ROOT}")

    assert r.status_code == 404


@pytest.mark.asyncio
async def test_a_non_mattermost_card_is_a_400(logged_in_client, session, user_id, monkeypatch):
    card = Card(
        user_id=user_id,
        account_id=None,
        source="manual",
        source_id="x",
        track="inbox",
        position=100,
        source_data={},
    )
    session.add(card)
    await session.commit()
    _patch_thread(monkeypatch, [_post(ROOT, 1_000)])

    r = await logged_in_client.get(f"/api/mm/context/{card.id}/thread/{ROOT}")

    assert r.status_code == 400


@pytest.mark.asyncio
async def test_a_card_without_a_channel_id_is_a_400(
    logged_in_client, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id, channel_id=None)
    _patch_thread(monkeypatch, [_post(ROOT, 1_000)])

    r = await logged_in_client.get(f"/api/mm/context/{card.id}/thread/{ROOT}")

    assert r.status_code == 400


@pytest.mark.asyncio
async def test_an_invalid_token_is_a_401(logged_in_client, session, user_id, monkeypatch):
    from waggle.integrations import mattermost as mm_module

    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    _patch_thread(monkeypatch, [_post(ROOT, 1_000)])

    async def boom(self) -> MMUser:
        raise MattermostTokenInvalidError("nope")

    monkeypatch.setattr(mm_module.MattermostClient, "verify_token", boom)

    r = await logged_in_client.get(f"/api/mm/context/{card.id}/thread/{ROOT}")

    assert r.status_code == 401


@pytest.mark.asyncio
async def test_an_unreachable_mattermost_is_a_502(logged_in_client, session, user_id, monkeypatch):
    from waggle.integrations import mattermost as mm_module

    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    _patch_thread(monkeypatch, [_post(ROOT, 1_000)])

    async def boom(self, post_id: str) -> dict[str, Any]:
        raise RuntimeError("connection refused")

    monkeypatch.setattr(mm_module.MattermostClient, "get_thread", boom)

    r = await logged_in_client.get(f"/api/mm/context/{card.id}/thread/{ROOT}")

    assert r.status_code == 502
    assert r.json()["detail"] == "mattermost error: RuntimeError"
