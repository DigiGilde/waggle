"""Integration tests for the mention-candidate routes (kind=user and kind=channel)."""

import uuid
from unittest.mock import AsyncMock

import httpx
import pytest
from httpx import AsyncClient

from waggle.integrations.mattermost import (
    MattermostClient,
    MattermostError,
    MattermostTokenInvalidError,
    MMChannelBrief,
    MMChannelMembership,
    MMTeam,
    MMUser,
    MMUserAutocomplete,
)
from waggle.models import Card, ConnectedAccount, User
from waggle.models.base import utcnow
from waggle.services import mm_targets_service


@pytest.fixture(autouse=True)
def _clear_target_cache(user_id):
    """The target-list cache outlives a request by design, and so also a test:
    a stale entry would serve another test's channels."""
    mm_targets_service.invalidate(user_id)
    yield
    mm_targets_service.invalidate(user_id)


async def _seed_card(
    session,
    user_id: str,
    *,
    source: str = "mattermost",
    source_data: dict | None = None,
    account_id: str | None = None,
) -> Card:
    c = Card(
        user_id=user_id,
        account_id=account_id,
        source=source,
        source_id="p-1",
        track="todo",
        position=100,
        source_data=source_data if source_data is not None else {"channel_id": "chan-1"},
    )
    session.add(c)
    await session.commit()
    await session.refresh(c)
    return c


async def _seed_mm_account(
    session, user_id: str, *, base_url: str = "https://mm.example.org/api/v4"
) -> ConnectedAccount:
    from waggle.config import get_settings
    from waggle.crypto import encrypt_token

    secret = get_settings().secret_key.get_secret_value()
    acct = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url=base_url,
        status="ok",
        token_encrypted=encrypt_token("test-token", secret),
        meta={"user_id": "me-user"},
    )
    session.add(acct)
    await session.commit()
    return acct


@pytest.mark.asyncio
async def test_mention_candidates_happy_path(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)

    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.autocomplete_users",
        AsyncMock(
            return_value=[
                MMUserAutocomplete(
                    id="u-1",
                    username="alice",
                    display_name="Alice A",
                    last_picture_update=1700000000000,
                ),
                MMUserAutocomplete(
                    id="u-2", username="bob", display_name="Bob B", last_picture_update=0
                ),
            ]
        ),
        raising=True,
    )

    r = await logged_in_client.post(f"/api/mm/cards/{card.id}/mention-candidates", json={"q": "al"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert len(body["users"]) == 2
    assert body["users"][0] == {
        "id": "u-1",
        "username": "alice",
        "display_name": "Alice A",
        "avatar_version": 1700000000000,
    }
    assert body["users"][1]["avatar_version"] == 0


@pytest.mark.asyncio
async def test_mention_candidates_empty_query_returns_channel_members(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)

    members = AsyncMock(
        return_value=[
            MMUserAutocomplete(
                id="u-1", username="alice", display_name="Alice A", last_picture_update=0
            )
        ]
    )
    autocomplete = AsyncMock(return_value=[])
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.list_channel_members",
        members,
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.autocomplete_users",
        autocomplete,
        raising=True,
    )

    r = await logged_in_client.post(f"/api/mm/cards/{card.id}/mention-candidates", json={})
    assert r.status_code == 200
    assert [u["username"] for u in r.json()["users"]] == ["alice"]
    # Bare `@` -> channel members (recent-prefill), not the autocomplete path.
    members.assert_awaited_once_with("chan-1", limit=100)
    autocomplete.assert_not_called()


@pytest.mark.asyncio
async def test_mention_candidates_unknown_card_returns_404(
    logged_in_client: AsyncClient, session, user_id
):
    await _seed_mm_account(session, user_id)
    r = await logged_in_client.post(
        f"/api/mm/cards/{uuid.uuid4()}/mention-candidates", json={"q": "a"}
    )
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_mention_candidates_other_users_card_returns_404(
    logged_in_client: AsyncClient, session, user_id
):
    await _seed_mm_account(session, user_id)
    other_user = User(
        oidc_sub="other-user-sub-139",
        email="other139@example.com",
        terms_accepted_at=utcnow(),
        terms_version=1,
    )
    session.add(other_user)
    await session.flush()
    other = await _seed_card(session, other_user.id)
    r = await logged_in_client.post(f"/api/mm/cards/{other.id}/mention-candidates", json={"q": "a"})
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_mention_candidates_non_mm_card_returns_400(
    logged_in_client: AsyncClient, session, user_id
):
    await _seed_mm_account(session, user_id)
    # source != mattermost. Card model only allows "mattermost" via the
    # API, but a defensively crafted row exercises the branch.
    card = await _seed_card(session, user_id, source="rss")
    r = await logged_in_client.post(f"/api/mm/cards/{card.id}/mention-candidates", json={"q": "a"})
    assert r.status_code == 400


@pytest.mark.asyncio
async def test_mention_candidates_missing_channel_id_returns_400(
    logged_in_client: AsyncClient, session, user_id
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, source_data={}, account_id=acct.id)
    r = await logged_in_client.post(f"/api/mm/cards/{card.id}/mention-candidates", json={"q": "a"})
    assert r.status_code == 400


@pytest.mark.asyncio
async def test_mention_candidates_rejects_invalid_query_chars(
    logged_in_client: AsyncClient, session, user_id
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    r = await logged_in_client.post(
        f"/api/mm/cards/{card.id}/mention-candidates", json={"q": "a;b"}
    )
    assert r.status_code == 400
    assert r.json()["detail"] == "invalid query"


@pytest.mark.asyncio
async def test_mention_candidates_accepts_spaced_full_name(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    spy = AsyncMock(
        return_value=[
            MMUserAutocomplete(
                id="u-9",
                username="anne.schuth",
                display_name="Anne Schuth",
                last_picture_update=0,
            )
        ]
    )
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.autocomplete_users", spy, raising=True
    )

    r = await logged_in_client.post(
        f"/api/mm/cards/{card.id}/mention-candidates", json={"q": "  anne schuth  "}
    )
    assert r.status_code == 200, r.text
    assert r.json()["users"][0]["username"] == "anne.schuth"
    # Surrounding whitespace is stripped; the multi-term name reaches MM.
    spy.assert_awaited_once_with("chan-1", "anne schuth", limit=20)


@pytest.mark.asyncio
async def test_mention_candidates_whitespace_only_query_falls_back_to_members(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    members = AsyncMock(return_value=[])
    autocomplete = AsyncMock(return_value=[])
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.list_channel_members",
        members,
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.autocomplete_users",
        autocomplete,
        raising=True,
    )

    r = await logged_in_client.post(
        f"/api/mm/cards/{card.id}/mention-candidates", json={"q": "   "}
    )
    assert r.status_code == 200
    assert r.json() == {"users": [], "channels": []}
    # Whitespace strips to empty -> the channel-members (prefill) path.
    members.assert_awaited_once_with("chan-1", limit=100)
    autocomplete.assert_not_called()


@pytest.mark.asyncio
async def test_mention_candidates_rejects_overlong_query(
    logged_in_client: AsyncClient, session, user_id
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    r = await logged_in_client.post(
        f"/api/mm/cards/{card.id}/mention-candidates", json={"q": "a" * 65}
    )
    # Pydantic body max_length=64 -> 422 before the handler runs.
    assert r.status_code == 422


@pytest.mark.asyncio
async def test_mention_candidates_token_invalid_returns_401(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.autocomplete_users",
        AsyncMock(side_effect=MattermostTokenInvalidError("unauthorized")),
        raising=True,
    )
    r = await logged_in_client.post(f"/api/mm/cards/{card.id}/mention-candidates", json={"q": "a"})
    assert r.status_code == 401
    assert r.json()["detail"] == "mattermost token invalid"


@pytest.mark.asyncio
async def test_mention_candidates_upstream_error_returns_502_sanitized(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.autocomplete_users",
        AsyncMock(side_effect=MattermostError("autocomplete failed: HTTP 500")),
        raising=True,
    )
    r = await logged_in_client.post(f"/api/mm/cards/{card.id}/mention-candidates", json={"q": "a"})
    assert r.status_code == 502
    # Detail must not leak the upstream message body.
    assert r.json()["detail"] == "mattermost error: MattermostError"


@pytest.mark.asyncio
async def test_mention_candidates_requires_auth(client: AsyncClient, session, user_id):
    card = await _seed_card(session, user_id)
    r = await client.post(f"/api/mm/cards/{card.id}/mention-candidates", json={"q": "a"})
    assert r.status_code == 401


# --- channel-scoped mention-candidates (new-message composer) ---------------


@pytest.mark.asyncio
async def test_channel_mention_candidates_happy_path(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.autocomplete_users",
        AsyncMock(
            return_value=[
                MMUserAutocomplete(
                    id="u-1", username="alice", display_name="Alice A", last_picture_update=0
                ),
            ]
        ),
        raising=True,
    )
    r = await logged_in_client.post(
        "/api/mm/mention-candidates",
        json={"account_id": str(acct.id), "channel_id": "chan-9", "q": "al"},
    )
    assert r.status_code == 200
    assert [u["username"] for u in r.json()["users"]] == ["alice"]


@pytest.mark.asyncio
async def test_channel_mention_candidates_bare_at_lists_members(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.list_channel_members",
        AsyncMock(
            return_value=[
                MMUserAutocomplete(
                    id="u-2", username="bob", display_name="Bob B", last_picture_update=0
                ),
            ]
        ),
        raising=True,
    )
    r = await logged_in_client.post(
        "/api/mm/mention-candidates",
        json={"account_id": str(acct.id), "channel_id": "chan-9"},
    )
    assert r.status_code == 200
    assert [u["username"] for u in r.json()["users"]] == ["bob"]


@pytest.mark.asyncio
async def test_channel_mention_candidates_rejects_invalid_query(
    logged_in_client: AsyncClient, session, user_id
):
    acct = await _seed_mm_account(session, user_id)
    r = await logged_in_client.post(
        "/api/mm/mention-candidates",
        json={"account_id": str(acct.id), "channel_id": "chan-9", "q": "bad!query"},
    )
    assert r.status_code == 400


@pytest.mark.asyncio
async def test_channel_mention_candidates_other_users_account_returns_404(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    """account_id comes straight from the request body, so the user_id filter in
    get_mm_client_for_card is the only tenant guard. Pin it: another user's
    account must 404 without ever touching Mattermost."""
    other_user = User(
        oidc_sub="other-user-sub-380",
        email="other380@example.com",
        terms_accepted_at=utcnow(),
        terms_version=1,
    )
    session.add(other_user)
    await session.flush()
    other_acct = await _seed_mm_account(session, other_user.id)

    members = AsyncMock(return_value=[])
    autocomplete = AsyncMock(return_value=[])
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.list_channel_members",
        members,
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.autocomplete_users",
        autocomplete,
        raising=True,
    )

    r = await logged_in_client.post(
        "/api/mm/mention-candidates",
        json={"account_id": str(other_acct.id), "channel_id": "chan-9", "q": "al"},
    )
    assert r.status_code == 404
    members.assert_not_called()
    autocomplete.assert_not_called()


@pytest.mark.asyncio
async def test_channel_mention_candidates_requires_auth(client: AsyncClient, session, user_id):
    acct = await _seed_mm_account(session, user_id)
    r = await client.post(
        "/api/mm/mention-candidates",
        json={"account_id": str(acct.id), "channel_id": "chan-9", "q": "a"},
    )
    assert r.status_code == 401


# --- kind=channel (`~channel` typeahead) ------------------------------------

_TEAMS = [
    MMTeam(id="t-1", name="acme", display_name="Acme"),
    MMTeam(id="t-2", name="ops", display_name="Ops"),
]

# The posting channel is chan-1 (t-1), and the other team's `ops-algemeen` is
# the most recent of all, so "same team first" cannot coincide with recency.
_CHANS = [
    MMChannelBrief(
        id="chan-1",
        type="O",
        display_name="Algemeen",
        name="algemeen",
        team_id="t-1",
        last_post_at=5000,
    ),
    MMChannelBrief(
        id="chan-2",
        type="P",
        display_name="Geheim",
        name="geheim",
        team_id="t-1",
        last_post_at=3000,
    ),
    MMChannelBrief(
        id="chan-3",
        type="O",
        display_name="Kwartaalcijfers",
        name="q3-cijfers",
        team_id="t-1",
        last_post_at=100,
    ),
    MMChannelBrief(
        id="chan-4",
        type="O",
        display_name="Ops algemeen",
        name="ops-algemeen",
        team_id="t-2",
        last_post_at=9000,
    ),
    MMChannelBrief(
        id="chan-5",
        type="P",
        display_name="Ops oud",
        name="ops-oud",
        team_id="t-2",
        last_post_at=1000,
    ),
    MMChannelBrief(
        id="dm-1",
        type="D",
        display_name="",
        name="me-user__u-2",
        team_id="",
        last_post_at=8000,
    ),
    MMChannelBrief(
        id="grp-1",
        type="G",
        display_name="Groepje",
        name="grp",
        team_id="",
        last_post_at=7000,
    ),
]


def _patch_targets(monkeypatch, *, channels=None, boom=None):
    """Patch every MM call the target list is built from. `boom` fails the first
    of them, which is what an expired token or a dead server hits."""
    channels = _CHANS if channels is None else channels
    verify = boom or AsyncMock(return_value=MMUser(id="me-user", username="me", display_name="Me"))
    for name, mock in (
        ("verify_token", verify),
        ("list_my_teams", AsyncMock(return_value=list(_TEAMS))),
        ("list_my_channels", AsyncMock(return_value=list(channels))),
        (
            "list_my_channel_memberships",
            AsyncMock(
                return_value=[
                    MMChannelMembership(
                        channel_id=c.id,
                        msg_count=0,
                        msg_count_root=0,
                        mention_count=0,
                        mention_count_root=0,
                        last_viewed_at_ms=c.last_post_at,
                        muted=False,
                    )
                    for c in channels
                ]
            ),
        ),
        ("get_users_by_ids", AsyncMock(return_value={})),
    ):
        monkeypatch.setattr(
            f"waggle.integrations.mattermost.MattermostClient.{name}", mock, raising=True
        )
    return verify


async def _channels(client: AsyncClient, acct_id, **body) -> list[dict]:
    r = await client.post(
        "/api/mm/mention-candidates",
        json={"account_id": str(acct_id), "kind": "channel", **body},
    )
    assert r.status_code == 200, r.text
    assert r.json()["users"] == []
    return r.json()["channels"]


@pytest.mark.asyncio
async def test_channel_candidates_cross_every_team_with_the_posting_team_first(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    _patch_targets(monkeypatch)

    got = await _channels(logged_in_client, acct.id, channel_id="chan-1")
    assert [c["display_name"] for c in got] == [
        "Algemeen",
        "Geheim",
        "Kwartaalcijfers",
        "Ops algemeen",
        "Ops oud",
    ]
    assert [c["same_team"] for c in got] == [True, True, True, False, False]
    assert got[0] == {
        "id": "chan-1",
        "display_name": "Algemeen",
        "type": "O",
        "same_team": True,
        # Empty on a same-team row: the meta line renders the reference instead.
        "team_display_name": "",
        "reference": "~algemeen",
    }
    assert got[3]["team_display_name"] == "Ops"
    assert got[3]["reference"] == "https://mm.example.org/ops/channels/ops-algemeen"


@pytest.mark.asyncio
async def test_channel_candidate_rows_carry_no_slug_of_their_own(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    """The row is a reference plus labels; the slugs stay in the service. Assert
    on the key set so re-adding `name`/`url` fails here."""
    acct = await _seed_mm_account(session, user_id)
    _patch_targets(monkeypatch)

    got = await _channels(logged_in_client, acct.id, channel_id="chan-1")
    assert {frozenset(c) for c in got} == {
        frozenset({"id", "display_name", "type", "same_team", "team_display_name", "reference"})
    }


@pytest.mark.asyncio
async def test_channel_candidates_without_a_channel_id_are_never_same_team(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    _patch_targets(monkeypatch)

    got = await _channels(logged_in_client, acct.id)
    assert [c["display_name"] for c in got] == [
        "Ops algemeen",
        "Algemeen",
        "Geheim",
        "Ops oud",
        "Kwartaalcijfers",
    ]
    assert not any(c["same_team"] for c in got)
    assert all(c["reference"].startswith("https://mm.example.org/") for c in got)


@pytest.mark.asyncio
async def test_channel_candidates_skip_dms_and_group_conversations(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    """Neither has a team or a `~slug`, so neither has a form to insert."""
    acct = await _seed_mm_account(session, user_id)
    _patch_targets(monkeypatch)

    got = await _channels(logged_in_client, acct.id, channel_id="chan-1")
    assert {c["id"] for c in got}.isdisjoint({"dm-1", "grp-1"})
    assert {c["type"] for c in got} == {"O", "P"}


@pytest.mark.asyncio
async def test_channel_candidates_in_a_dm_have_no_current_team(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    """Every channel is still offered - a URL resolves anywhere."""
    acct = await _seed_mm_account(session, user_id)
    _patch_targets(monkeypatch)

    got = await _channels(logged_in_client, acct.id, channel_id="dm-1")
    assert len(got) == 5
    assert not any(c["same_team"] for c in got)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("q", "expected"),
    [
        ("Q3", ["Kwartaalcijfers"]),  # slug only, case-insensitively
        ("KWARTAAL", ["Kwartaalcijfers"]),  # display name only
        ("ops", ["Ops algemeen", "Ops oud"]),
        ("  geheim  ", ["Geheim"]),
        ("nietsvanwaar", []),
    ],
)
async def test_channel_candidates_match_slug_and_display_name_case_insensitively(
    logged_in_client: AsyncClient, session, user_id, monkeypatch, q, expected
):
    acct = await _seed_mm_account(session, user_id)
    _patch_targets(monkeypatch)

    got = await _channels(logged_in_client, acct.id, channel_id="chan-1", q=q)
    assert [c["display_name"] for c in got] == expected


@pytest.mark.asyncio
async def test_channel_candidates_are_capped(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    many = [
        MMChannelBrief(
            id=f"c-{i}",
            type="O",
            display_name=f"Kanaal {i}",
            name=f"kanaal-{i}",
            team_id="t-1",
            last_post_at=1000 - i,
        )
        for i in range(30)
    ]
    _patch_targets(monkeypatch, channels=many)

    got = await _channels(logged_in_client, acct.id, channel_id="c-0")
    assert len(got) == 20
    assert [c["reference"] for c in got] == [f"~kanaal-{i}" for i in range(20)]


@pytest.mark.asyncio
async def test_channel_candidates_url_survives_a_trailing_slash_base_url(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id, base_url="https://mm.example.org/api/v4/")
    _patch_targets(monkeypatch)

    got = await _channels(logged_in_client, acct.id, channel_id="chan-1", q="algemeen")
    # Same team -> `~slug`; the other team's row is the one carrying a URL.
    assert [c["reference"] for c in got] == [
        "~algemeen",
        "https://mm.example.org/ops/channels/ops-algemeen",
    ]


@pytest.mark.asyncio
async def test_channel_candidates_are_served_from_the_target_cache(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    _patch_targets(monkeypatch)
    channels = AsyncMock(return_value=list(_CHANS))
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.list_my_channels", channels, raising=True
    )

    for q in ("a", "al", "alg"):
        assert await _channels(logged_in_client, acct.id, channel_id="chan-1", q=q)
    channels.assert_awaited_once()


@pytest.mark.asyncio
async def test_targets_never_ship_a_channel_or_team_slug(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    """The typeahead needs the MM slugs, the composer's target picker does not.
    They stay inside mm_targets_service, so the picker's payload is no longer a
    slug inventory of every channel and team the account can see. Assert on the
    key set rather than on two names, so re-adding any slug field fails here."""
    acct = await _seed_mm_account(session, user_id)
    _patch_targets(monkeypatch)

    r = await logged_in_client.get(f"/api/mm/targets?account_id={acct.id}")
    assert r.status_code == 200, r.text
    items = r.json()["items"]
    assert len(items) == 7
    keys = set().union(*(set(i) for i in items))
    assert keys.isdisjoint({"channel_name", "team_name", "name", "slug", "url"})
    # And nothing anonymous either: the whole whitelist, spelled out.
    assert keys == {
        "kind",
        "display_name",
        "channel_id",
        "channel_type",
        "team_id",
        "team_display_name",
        "mm_user_id",
        "username",
        "avatar_version",
        "last_viewed_at",
        "last_post_at",
        "muted",
    }
    # The slugs are still there to build a reference from, one layer down.
    got = await _channels(logged_in_client, acct.id, channel_id="chan-1")
    assert got[0]["reference"] == "~algemeen"


@pytest.mark.asyncio
async def test_card_channel_candidates_scope_same_team_on_the_cards_channel(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(
        session, user_id, account_id=acct.id, source_data={"channel_id": "chan-4"}
    )
    _patch_targets(monkeypatch)

    r = await logged_in_client.post(
        f"/api/mm/cards/{card.id}/mention-candidates", json={"q": "ops", "kind": "channel"}
    )
    assert r.status_code == 200, r.text
    # chan-4 sits in t-2, so the Ops channels are the same-team ones here.
    assert [(c["reference"], c["same_team"]) for c in r.json()["channels"]] == [
        ("~ops-algemeen", True),
        ("~ops-oud", True),
    ]


@pytest.mark.asyncio
async def test_card_without_an_account_returns_404(logged_in_client: AsyncClient, session, user_id):
    await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=None)
    r = await logged_in_client.post(
        f"/api/mm/cards/{card.id}/mention-candidates", json={"kind": "channel"}
    )
    assert r.status_code == 404
    assert r.json()["detail"] == "mattermost not linked"


@pytest.mark.asyncio
async def test_user_candidates_require_a_channel_id(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    """`@user` stays channel-scoped: without a channel there is no member list."""
    acct = await _seed_mm_account(session, user_id)
    members = AsyncMock(return_value=[])
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.list_channel_members",
        members,
        raising=True,
    )
    r = await logged_in_client.post("/api/mm/mention-candidates", json={"account_id": str(acct.id)})
    assert r.status_code == 400
    assert r.json()["detail"] == "channel_id required for kind=user"
    members.assert_not_called()


@pytest.mark.asyncio
async def test_channel_candidates_token_invalid_returns_401(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    boom = AsyncMock(side_effect=MattermostTokenInvalidError("unauthorized"))
    _patch_targets(monkeypatch, boom=boom)
    r = await logged_in_client.post(
        "/api/mm/mention-candidates",
        json={"account_id": str(acct.id), "channel_id": "chan-1", "q": "a", "kind": "channel"},
    )
    assert r.status_code == 401
    assert r.json()["detail"] == "mattermost token invalid"
    boom.assert_awaited()


@pytest.mark.asyncio
async def test_channel_candidates_upstream_error_returns_502_sanitized(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    acct = await _seed_mm_account(session, user_id)
    boom = AsyncMock(side_effect=MattermostError("list channels failed: HTTP 500"))
    _patch_targets(monkeypatch, boom=boom)
    r = await logged_in_client.post(
        "/api/mm/mention-candidates",
        json={"account_id": str(acct.id), "channel_id": "chan-1", "q": "a", "kind": "channel"},
    )
    assert r.status_code == 502
    assert r.json()["detail"] == "mattermost error: MattermostError"
    boom.assert_awaited()


@pytest.mark.asyncio
async def test_channel_candidates_401_on_the_wire_returns_401(
    logged_in_client: AsyncClient, session, user_id, monkeypatch
):
    """The whole path over a real client, nothing patched above the transport."""
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"message": "unauthorized"})

    monkeypatch.setattr(
        "waggle.api.deps.build_mm_client",
        lambda account, settings: MattermostClient(
            "https://mm.example.org/api/v4", "tok", transport=httpx.MockTransport(handler)
        ),
        raising=True,
    )

    r = await logged_in_client.post(
        "/api/mm/mention-candidates",
        json={"account_id": str(acct.id), "channel_id": "chan-1", "q": "a", "kind": "channel"},
    )
    assert r.status_code == 401
    assert r.json()["detail"] == "mattermost token invalid"


@pytest.mark.asyncio
async def test_kind_defaults_to_user(logged_in_client: AsyncClient, session, user_id, monkeypatch):
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)
    targets = _patch_targets(monkeypatch)
    monkeypatch.setattr(
        "waggle.integrations.mattermost.MattermostClient.autocomplete_users",
        AsyncMock(
            return_value=[
                MMUserAutocomplete(
                    id="u-1", username="alice", display_name="Alice A", last_picture_update=0
                )
            ]
        ),
        raising=True,
    )

    r = await logged_in_client.post(f"/api/mm/cards/{card.id}/mention-candidates", json={"q": "al"})
    assert r.status_code == 200
    assert [u["username"] for u in r.json()["users"]] == ["alice"]
    assert r.json()["channels"] == []
    targets.assert_not_called()


@pytest.mark.asyncio
async def test_unknown_kind_returns_422(logged_in_client: AsyncClient, session, user_id):
    acct = await _seed_mm_account(session, user_id)
    r = await logged_in_client.post(
        "/api/mm/mention-candidates",
        json={"account_id": str(acct.id), "channel_id": "chan-9", "kind": "team"},
    )
    assert r.status_code == 422
