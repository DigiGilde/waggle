"""Integration tests for the new-message composer lookups
(GET /api/mm/targets, POST /api/mm/people): auth/account resolution, query
validation, team_ids parsing, response shape and upstream-error mapping.

The service composition is unit-tested in test_mm_targets_service.py; here the
service is patched so these tests stay about the endpoint wiring.
"""

from __future__ import annotations

import os
import uuid

from waggle.api import mm_compose
from waggle.crypto import encrypt_token
from waggle.integrations.mattermost import (
    MattermostError,
    MattermostTokenInvalidError,
    MMChannelBrief,
    MMUser,
)
from waggle.models import ConnectedAccount
from waggle.schemas.mm_targets import Target
from waggle.services import mm_targets_service


async def _seed_account(session, user_id: str, *, status: str = "ok") -> str:
    secret = os.environ["WAGGLE_SECRET_KEY"]
    acct = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url="https://chat.example.com",
        token_encrypted=encrypt_token("placeholder-token-12345", secret),
        status=status,
        meta={},
    )
    session.add(acct)
    await session.flush()
    return acct.id


# --- /api/mm/targets --------------------------------------------------------


async def test_targets_returns_items(logged_in_client, session, user_id, monkeypatch) -> None:
    acct = await _seed_account(session, user_id)

    async def fake_get_targets(client, uid, account_id, *, refresh):
        assert (uid, account_id, refresh) == (user_id, acct, False)
        return [
            Target(kind="channel", channel_id="c1", channel_type="O", display_name="Town Square")
        ]

    monkeypatch.setattr(mm_targets_service, "get_targets", fake_get_targets)
    r = await logged_in_client.get(f"/api/mm/targets?account_id={acct}")
    assert r.status_code == 200
    body = r.json()
    assert body["items"][0]["channel_id"] == "c1"
    # Whitelist: no avatar_url is ever emitted.
    assert "avatar_url" not in body["items"][0]


async def test_targets_refresh_flag_forwarded(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_account(session, user_id)
    seen = {}

    async def fake_get_targets(client, uid, account_id, *, refresh):
        seen["refresh"] = refresh
        return []

    monkeypatch.setattr(mm_targets_service, "get_targets", fake_get_targets)
    await logged_in_client.get(f"/api/mm/targets?account_id={acct}&refresh=1")
    assert seen["refresh"] is True


async def test_targets_unknown_account_404(logged_in_client) -> None:
    # get_mm_client_for_card scopes by user_id, so an unknown id and another
    # user's account are the same "not found" 404 (existence never leaks).
    r = await logged_in_client.get(f"/api/mm/targets?account_id={uuid.uuid4()}")
    assert r.status_code == 404


async def test_targets_skips_unknown_channel_type_and_returns_200(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """An unknown channel type (e.g. a widened MM whitelist someone forgot to
    also widen ChannelType for) must be skipped, not blow up the request.
    Exercises the real mm_targets_service.get_targets, not a monkeypatched
    stand-in, so it proves the whole path from a raw MM channel type through."""
    acct = await _seed_account(session, user_id)

    class _StubClient:
        async def verify_token(self):
            return MMUser(id="me", username="me", display_name="Me")

        async def list_my_teams(self):
            return []

        async def list_my_channels(self):
            return [
                MMChannelBrief(
                    id="c1", type="O", display_name="Town Square", name="", team_id="t1"
                ),
                MMChannelBrief(id="x1", type="X", display_name="Weird", name="", team_id=""),
            ]

        async def list_my_channel_memberships(self):
            return []

        async def get_users_by_ids(self, ids):
            return {}

    async def fake_get_mm_client_for_card(session, settings, user_id, account_id):
        return _StubClient()

    monkeypatch.setattr(mm_compose, "get_mm_client_for_card", fake_get_mm_client_for_card)
    r = await logged_in_client.get(f"/api/mm/targets?account_id={acct}")
    assert r.status_code == 200
    ids = [t["channel_id"] for t in r.json()["items"]]
    assert ids == ["c1"]


async def test_targets_maps_token_invalid_401_and_error_502(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_account(session, user_id)

    async def boom_401(*a, **k):
        raise MattermostTokenInvalidError("nope")

    monkeypatch.setattr(mm_targets_service, "get_targets", boom_401)
    assert (await logged_in_client.get(f"/api/mm/targets?account_id={acct}")).status_code == 401

    async def boom_502(*a, **k):
        raise MattermostError("upstream", status_code=500)

    monkeypatch.setattr(mm_targets_service, "get_targets", boom_502)
    assert (await logged_in_client.get(f"/api/mm/targets?account_id={acct}")).status_code == 502


# --- /api/mm/people ---------------------------------------------------------


async def test_people_short_query_400_no_mm_call(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    await _seed_account(session, user_id)
    called = {"n": 0}
    monkeypatch.setattr(
        mm_targets_service, "get_people", lambda *a, **k: called.__setitem__("n", called["n"] + 1)
    )
    r = await logged_in_client.post(
        "/api/mm/people", json={"account_id": str(uuid.uuid4()), "q": "a"}
    )
    assert r.status_code == 400
    assert called["n"] == 0


async def test_people_invalid_query_charset_400(logged_in_client) -> None:
    r = await logged_in_client.post(
        "/api/mm/people", json={"account_id": str(uuid.uuid4()), "q": "<script>"}
    )
    assert r.status_code == 400


async def test_people_returns_items_and_parses_team_ids(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_account(session, user_id)
    seen = {}

    async def fake_get_people(client, query, team_ids):
        seen["query"] = query
        seen["team_ids"] = team_ids
        return [Target(kind="person", mm_user_id="u1", username="sam", display_name="Sam")]

    monkeypatch.setattr(mm_targets_service, "get_people", fake_get_people)
    good = "a" * 26
    r = await logged_in_client.post(
        "/api/mm/people",
        json={"account_id": str(acct), "q": "sam", "team_ids": [good, "too-short"]},
    )
    assert r.status_code == 200
    assert r.json()["items"][0]["mm_user_id"] == "u1"
    # Only the well-formed 26-char team id survives; the junk id is dropped.
    assert seen["team_ids"] == [good]
    assert seen["query"] == "sam"


async def test_people_maps_token_invalid_401(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_account(session, user_id)

    async def boom(*a, **k):
        raise MattermostTokenInvalidError("nope")

    monkeypatch.setattr(mm_targets_service, "get_people", boom)
    r = await logged_in_client.post("/api/mm/people", json={"account_id": str(acct), "q": "sam"})
    assert r.status_code == 401


async def test_people_maps_upstream_error_502(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_account(session, user_id)

    async def boom(*a, **k):
        raise MattermostError("upstream", status_code=500)

    monkeypatch.setattr(mm_targets_service, "get_people", boom)
    r = await logged_in_client.post("/api/mm/people", json={"account_id": str(acct), "q": "sam"})
    assert r.status_code == 502
