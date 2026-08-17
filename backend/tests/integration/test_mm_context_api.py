"""Integration tests for /api/mm/context/{card_id}."""

from __future__ import annotations

from typing import Any

import pytest

from waggle.config import get_settings
from waggle.crypto import encrypt_token
from waggle.integrations.mattermost import MattermostTokenInvalidError, MMUser
from waggle.models import Card, ConnectedAccount

ANCHOR = "p-anchor"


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
        "post_id": ANCHOR,
        "channel_id": "c1",
        "channel_display_name": "ontwikkeling",
        "message": "anchor",
    }
    source_data.update(sd)
    card = Card(
        user_id=user_id,
        account_id=account_id,
        source="mattermost",
        source_id=ANCHOR,
        track="inbox",
        position=100,
        source_data=source_data,
    )
    session.add(card)
    await session.commit()
    return card


def _post(pid: str, create_at: int, *, user: str = "u-a", msg: str = "") -> dict[str, Any]:
    return {
        "id": pid,
        "channel_id": "c1",
        "user_id": user,
        "message": msg or pid,
        "create_at": create_at,
        "root_id": "",
        "metadata": {},
    }


def _patch(
    monkeypatch,
    *,
    before: list[dict[str, Any]],
    after: list[dict[str, Any]],
    anchor: dict[str, Any] | None = None,
) -> None:
    """Stub the four MM calls the endpoint makes.

    `anchor=None` means "the anchor is still there"; pass `{}` for a deleted one.
    """
    from waggle.integrations import mattermost as mm_module

    resolved_anchor = _post(ANCHOR, 5_000, msg="anchor") if anchor is None else anchor

    async def fake_verify(self) -> MMUser:
        return MMUser(id="u-me", username="me", display_name="Me")

    async def fake_get_post(self, post_id: str) -> dict[str, Any]:
        return resolved_anchor

    async def fake_channel_posts(
        self, channel_id: str, *, before=None, after=None, per_page=5
    ) -> dict[str, Any]:
        posts = before_posts if before else after_posts
        return {"order": [p["id"] for p in posts], "posts": {p["id"]: p for p in posts}}

    async def fake_users(self, user_ids: list[str]) -> dict[str, dict[str, Any]]:
        return {
            uid: {"id": uid, "username": uid, "first_name": "", "last_name": ""} for uid in user_ids
        }

    before_posts = before
    after_posts = after
    monkeypatch.setattr(mm_module.MattermostClient, "verify_token", fake_verify)
    monkeypatch.setattr(mm_module.MattermostClient, "get_post", fake_get_post)
    monkeypatch.setattr(mm_module.MattermostClient, "get_channel_posts", fake_channel_posts)
    monkeypatch.setattr(mm_module.MattermostClient, "get_users_by_ids", fake_users)


@pytest.mark.asyncio
async def test_window_returns_before_anchor_after_in_time_order(
    logged_in_client, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    _patch(
        monkeypatch,
        before=[_post("p-b2", 4_000), _post("p-b1", 3_000)],
        after=[_post("p-a1", 6_000)],
    )

    r = await logged_in_client.get(f"/api/mm/context/{card.id}")

    assert r.status_code == 200, r.text
    body = r.json()
    assert [m["post_id"] for m in body["messages"]] == ["p-b1", "p-b2", ANCHOR, "p-a1"]
    assert [m["is_saved"] for m in body["messages"]] == [False, False, True, False]
    assert body["saved_post_id"] == ANCHOR
    assert body["oldest_post_id"] == "p-b1"
    assert body["newest_post_id"] == "p-a1"


@pytest.mark.asyncio
async def test_has_more_is_true_only_when_a_full_page_came_back(
    logged_in_client, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    _patch(
        monkeypatch,
        before=[_post(f"p-b{i}", 1_000 + i) for i in range(5)],
        after=[_post("p-a1", 6_000)],
    )

    body = (await logged_in_client.get(f"/api/mm/context/{card.id}?limit=5")).json()

    assert body["has_more_before"] is True
    assert body["has_more_after"] is False


@pytest.mark.asyncio
async def test_before_cursor_returns_only_that_page_without_the_anchor(
    logged_in_client, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    _patch(monkeypatch, before=[_post("p-b1", 3_000)], after=[])

    body = (await logged_in_client.get(f"/api/mm/context/{card.id}?before_id=p-b2")).json()

    assert [m["post_id"] for m in body["messages"]] == ["p-b1"]
    # Not queried in this mode, so "unknown" rather than "nothing there".
    assert body["has_more_after"] is None


@pytest.mark.asyncio
async def test_after_cursor_returns_only_that_page(logged_in_client, session, user_id, monkeypatch):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    _patch(monkeypatch, before=[], after=[_post("p-a9", 9_000)])

    body = (await logged_in_client.get(f"/api/mm/context/{card.id}?after_id=p-a8")).json()

    assert [m["post_id"] for m in body["messages"]] == ["p-a9"]
    # Not queried in this mode, so "unknown" rather than "nothing there".
    assert body["has_more_before"] is None


@pytest.mark.asyncio
async def test_both_cursors_is_400(logged_in_client, session, user_id, monkeypatch):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    _patch(monkeypatch, before=[], after=[])

    r = await logged_in_client.get(f"/api/mm/context/{card.id}?before_id=a&after_id=b")

    assert r.status_code == 400


@pytest.mark.asyncio
async def test_card_without_channel_id_is_400(logged_in_client, session, user_id, monkeypatch):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id, channel_id=None)
    _patch(monkeypatch, before=[], after=[])

    r = await logged_in_client.get(f"/api/mm/context/{card.id}")

    assert r.status_code == 400


@pytest.mark.asyncio
async def test_unknown_card_is_404(logged_in_client):
    import uuid as _uuid

    r = await logged_in_client.get(f"/api/mm/context/{_uuid.uuid4()}")

    assert r.status_code == 404


@pytest.mark.asyncio
async def test_non_mattermost_card_is_400(logged_in_client, session, user_id):
    card = Card(
        user_id=user_id,
        account_id=None,
        source="github",
        source_id="x",
        track="inbox",
        position=100,
        source_data={},
    )
    session.add(card)
    await session.commit()

    r = await logged_in_client.get(f"/api/mm/context/{card.id}")

    assert r.status_code == 400


@pytest.mark.asyncio
async def test_invalid_token_is_401(logged_in_client, session, user_id, monkeypatch):
    from waggle.integrations import mattermost as mm_module

    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)

    async def boom(self, *a, **k):
        raise MattermostTokenInvalidError("nope")

    monkeypatch.setattr(mm_module.MattermostClient, "verify_token", boom)

    r = await logged_in_client.get(f"/api/mm/context/{card.id}")

    assert r.status_code == 401


@pytest.mark.asyncio
async def test_upstream_failure_is_502_without_leaking_the_url(
    logged_in_client, session, user_id, monkeypatch
):
    from waggle.integrations import mattermost as mm_module

    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)

    async def fake_verify(self):
        return MMUser(id="u-me", username="me", display_name="Me")

    async def boom(self, *a, **k):
        raise RuntimeError("https://mm.example/api/v4 token=secret")

    monkeypatch.setattr(mm_module.MattermostClient, "verify_token", fake_verify)
    monkeypatch.setattr(mm_module.MattermostClient, "get_channel_posts", boom)

    r = await logged_in_client.get(f"/api/mm/context/{card.id}")

    assert r.status_code == 502
    assert "mm.example" not in r.text
    assert "secret" not in r.text


@pytest.mark.asyncio
async def test_deleted_anchor_still_returns_the_surrounding_messages(
    logged_in_client, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    _patch(
        monkeypatch,
        before=[_post("p-b1", 3_000)],
        after=[_post("p-a1", 6_000)],
        anchor={},
    )

    body = (await logged_in_client.get(f"/api/mm/context/{card.id}")).json()

    assert [m["post_id"] for m in body["messages"]] == ["p-b1", "p-a1"]
    assert body["saved_post_id"] == ANCHOR


@pytest.mark.asyncio
async def test_user_lookup_failure_still_renders_messages(
    logged_in_client, session, user_id, monkeypatch
):
    from waggle.integrations import mattermost as mm_module

    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    _patch(monkeypatch, before=[_post("p-b1", 3_000)], after=[])

    async def boom(self, ids):
        raise RuntimeError("users down")

    monkeypatch.setattr(mm_module.MattermostClient, "get_users_by_ids", boom)

    body = (await logged_in_client.get(f"/api/mm/context/{card.id}")).json()

    assert [m["post_id"] for m in body["messages"]] == ["p-b1", ANCHOR]
    assert body["messages"][0]["author_display_name"] == ""


@pytest.mark.asyncio
async def test_only_order_describes_the_window(logged_in_client, session, user_id, monkeypatch):
    """MM pads `posts` with whole neighbouring threads, so `order` is the window.

    Rendering `posts.values()` here would put unrelated thread replies in the
    channel view, and would trip over an id `order` names but `posts` omits.
    """
    from waggle.integrations import mattermost as mm_module

    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    _patch(monkeypatch, before=[], after=[])

    async def padded(self, channel_id, *, before=None, after=None, per_page=5):
        if not before:
            return {"order": [], "posts": {}}
        return {
            "order": ["p-b1", "p-vanished"],
            "posts": {
                "p-b1": _post("p-b1", 3_000),
                "p-thread-reply": _post("p-thread-reply", 3_500),
            },
        }

    monkeypatch.setattr(mm_module.MattermostClient, "get_channel_posts", padded)

    body = (await logged_in_client.get(f"/api/mm/context/{card.id}")).json()

    assert [m["post_id"] for m in body["messages"]] == ["p-b1", ANCHOR]


@pytest.mark.asyncio
async def test_card_without_post_id_is_400(logged_in_client, session, user_id, monkeypatch):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id, post_id=None)
    _patch(monkeypatch, before=[], after=[])

    r = await logged_in_client.get(f"/api/mm/context/{card.id}")

    assert r.status_code == 400


@pytest.mark.asyncio
@pytest.mark.parametrize("field", ["post_id", "channel_id"])
async def test_non_string_ids_from_an_imported_card_are_400(
    logged_in_client, session, user_id, monkeypatch, field
):
    """source_data is an unvalidated blob, so an imported card can carry an int."""
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id, **{field: 12345})
    _patch(monkeypatch, before=[], after=[])

    r = await logged_in_client.get(f"/api/mm/context/{card.id}")

    assert r.status_code == 400


@pytest.mark.asyncio
async def test_identity_lookup_failure_still_renders_the_window(
    logged_in_client, session, user_id, monkeypatch
):
    from waggle.integrations import mattermost as mm_module

    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    _patch(monkeypatch, before=[_post("p-b1", 3_000)], after=[])

    async def boom(self):
        raise RuntimeError("who am i")

    monkeypatch.setattr(mm_module.MattermostClient, "verify_token", boom)

    body = (await logged_in_client.get(f"/api/mm/context/{card.id}")).json()

    assert [m["post_id"] for m in body["messages"]] == ["p-b1", ANCHOR]
    assert body["current_user"]["user_id"] == ""


@pytest.mark.asyncio
async def test_token_revoked_during_the_channel_fetch_is_401(
    logged_in_client, session, user_id, monkeypatch
):
    from waggle.integrations import mattermost as mm_module

    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    _patch(monkeypatch, before=[], after=[])

    async def boom(self, *a, **k):
        raise MattermostTokenInvalidError("revoked")

    monkeypatch.setattr(mm_module.MattermostClient, "get_channel_posts", boom)

    r = await logged_in_client.get(f"/api/mm/context/{card.id}")

    assert r.status_code == 401


@pytest.mark.asyncio
async def test_token_revoked_during_the_user_fetch_is_401(
    logged_in_client, session, user_id, monkeypatch
):
    from waggle.integrations import mattermost as mm_module

    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    _patch(monkeypatch, before=[_post("p-b1", 3_000)], after=[])

    async def boom(self, ids):
        raise MattermostTokenInvalidError("revoked")

    monkeypatch.setattr(mm_module.MattermostClient, "get_users_by_ids", boom)

    r = await logged_in_client.get(f"/api/mm/context/{card.id}")

    assert r.status_code == 401


@pytest.mark.asyncio
async def test_end_of_channel_returns_an_empty_window(
    logged_in_client, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    _patch(monkeypatch, before=[], after=[])

    body = (await logged_in_client.get(f"/api/mm/context/{card.id}?before_id=p-oldest")).json()

    assert body["messages"] == []
    assert body["oldest_post_id"] is None
    assert body["newest_post_id"] is None
    assert body["has_more_before"] is False


@pytest.mark.asyncio
@pytest.mark.parametrize("limit", [0, 21])
async def test_limit_outside_one_to_twenty_is_rejected(
    logged_in_client, session, user_id, monkeypatch, limit
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    _patch(monkeypatch, before=[], after=[])

    r = await logged_in_client.get(f"/api/mm/context/{card.id}?limit={limit}")

    assert r.status_code == 422


@pytest.mark.asyncio
async def test_dev_mock_serves_the_window_without_reaching_for_the_network(
    logged_in_client, app_with_session, session, user_id
):
    """WAGGLE_DEV_MM_MOCK=1 has to be able to serve this endpoint.

    Deliberately no monkeypatching of MattermostClient: a method the mock does
    not override falls through to the real HTTP call against the unroutable
    dev-mock host, which the endpoint reports as a 502.
    """
    from waggle.api.deps import settings_dep

    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    mocked = get_settings().model_copy(update={"dev_mm_mock": True})
    app_with_session.dependency_overrides[settings_dep] = lambda: mocked

    r = await logged_in_client.get(f"/api/mm/context/{card.id}")

    assert r.status_code == 200, r.text
    body = r.json()
    assert [m["is_saved"] for m in body["messages"]] == [False] * 5 + [True] + [False] * 5
    assert body["saved_post_id"] == ANCHOR
    assert body["has_more_before"] is True
    assert body["has_more_after"] is True
    assert all(m["author_display_name"] for m in body["messages"])


@pytest.mark.asyncio
async def test_dev_mock_anchor_reads_as_the_card_own_message(
    logged_in_client, app_with_session, session, user_id
):
    """Under the mock the saved post gets a body of its own, derived from its
    post id; only the messages around it carry the mock's own wording. A
    refs-only card has no text to hand over."""
    from waggle.api.deps import settings_dep

    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id, message="het echte kaartbericht")
    mocked = get_settings().model_copy(update={"dev_mm_mock": True})
    app_with_session.dependency_overrides[settings_dep] = lambda: mocked

    r = await logged_in_client.get(f"/api/mm/context/{card.id}")

    assert r.status_code == 200, r.text
    messages = r.json()["messages"]
    saved = [m["message"] for m in messages if m["is_saved"]]
    assert len(saved) == 1
    assert "Dev-mock" not in saved[0]
    assert all("Dev-mock" in m["message"] for m in messages if not m["is_saved"])


@pytest.mark.asyncio
async def test_context_requires_auth(client, session, user_id, monkeypatch):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    _patch(monkeypatch, before=[], after=[])

    r = await client.get(f"/api/mm/context/{card.id}")

    assert r.status_code == 401


@pytest.mark.asyncio
async def test_a_root_carries_the_reply_count_mattermost_sent(
    logged_in_client, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    busy = {**_post("p-b1", 3_000), "reply_count": 4}
    _patch(monkeypatch, before=[busy], after=[])

    r = await logged_in_client.get(f"/api/mm/context/{card.id}")

    assert r.status_code == 200, r.text
    counts = {m["post_id"]: m["reply_count"] for m in r.json()["messages"]}
    assert counts["p-b1"] == 4
    assert counts[ANCHOR] == 0


@pytest.mark.asyncio
async def test_a_saved_reply_never_carries_a_reply_count(
    logged_in_client, session, user_id, monkeypatch
):
    # GET /posts/{id} counts by RootId, so a reply comes back carrying its
    # whole thread's count. Rendering that would fold a reply onto itself.
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    reply = {**_post(ANCHOR, 5_000), "root_id": "p-root", "reply_count": 7}
    _patch(monkeypatch, before=[], after=[], anchor=reply)

    r = await logged_in_client.get(f"/api/mm/context/{card.id}")

    assert r.status_code == 200, r.text
    assert [m["reply_count"] for m in r.json()["messages"]] == [0]
