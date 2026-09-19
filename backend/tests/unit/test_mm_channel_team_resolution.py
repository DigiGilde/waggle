"""Channel + team resolution for card content.

The point of these tests is the round-trip count, not the values: resolving one
channel at a time is correct and was shipped, and it put initial load above ten
seconds on a few hundred cards. A wall-clock assertion would be flaky, so the
guard counts requests instead.
"""

import httpx
import pytest

from waggle.integrations.mattermost import MattermostClient, MattermostTokenInvalidError

# The process-level label caches are cleared per test by an autouse fixture in
# conftest.py; these tests count round trips and would otherwise read each
# other's warm cache.


def _channel(cid: str, *, team: str = "team-1", display: str = "", type_: str = "O") -> dict:
    return {
        "id": cid,
        "name": cid.replace("chan-", "kanaal-"),
        "display_name": display or f"Kanaal {cid.rsplit('-', 1)[-1]}",
        "team_id": team,
        "type": type_,
    }


def _recording_transport(
    handler,
) -> tuple[httpx.MockTransport, list[str]]:
    """A transport that records every path it is asked for."""
    seen: list[str] = []

    async def wrapped(request: httpx.Request) -> httpx.Response:
        seen.append(request.url.path)
        return await handler(request)

    return httpx.MockTransport(wrapped), seen


def _collection_handler(channels: list[dict], teams: list[dict]):
    async def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path.endswith("/users/me/channels"):
            return httpx.Response(200, json=channels)
        if path.endswith("/users/me/teams"):
            return httpx.Response(200, json=teams)
        raise AssertionError(f"unexpected request: {path}")

    return handler


@pytest.mark.asyncio
async def test_resolves_display_name_and_team_name_per_channel():
    channels = [
        _channel("chan-1", team="team-a", display="Algemeen"),
        _channel("chan-2", team="team-b", display="Ontwerp"),
    ]
    teams = [
        {"id": "team-a", "name": "kern", "display_name": "Kernteam"},
        {"id": "team-b", "name": "studio", "display_name": "Studio"},
    ]
    transport, _ = _recording_transport(_collection_handler(channels, teams))
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)

    got = await client.get_channels_with_team_names(["chan-1", "chan-2"])

    assert got["chan-1"][0].display_name == "Algemeen"
    assert got["chan-1"][0].type == "O"
    assert got["chan-1"][1] == "Kernteam"
    assert got["chan-2"][0].display_name == "Ontwerp"
    assert got["chan-2"][1] == "Studio"


@pytest.mark.asyncio
async def test_forty_channels_cost_two_round_trips():
    channels = [_channel(f"chan-{i}", team=f"team-{i % 3}") for i in range(40)]
    teams = [{"id": f"team-{i}", "name": f"t{i}", "display_name": f"T {i}"} for i in range(3)]
    transport, seen = _recording_transport(_collection_handler(channels, teams))
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)

    got = await client.get_channels_with_team_names([c["id"] for c in channels])

    assert len(got) == 40
    assert len(seen) == 2, f"expected 2 round trips, got {len(seen)}: {seen}"
    assert not [p for p in seen if p.startswith("/channels/")]
    assert not [p for p in seen if p.startswith("/teams/")]


@pytest.mark.asyncio
async def test_a_channel_the_user_left_falls_back_to_a_direct_fetch():
    """/users/me/channels only returns current memberships, so a card from a
    channel the user has left is absent there and still needs its own call."""
    channels = [_channel("chan-1", team="team-a")]
    teams = [{"id": "team-a", "name": "kern", "display_name": "Kernteam"}]
    base = _collection_handler(channels, teams)

    async def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path.endswith("/channels/chan-gone"):
            return httpx.Response(200, json=_channel("chan-gone", team="team-z", display="Weg"))
        if path.endswith("/teams/team-z"):
            return httpx.Response(200, json={"id": "team-z", "name": "oud", "display_name": "Oud"})
        return await base(request)

    transport, seen = _recording_transport(handler)
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)

    got = await client.get_channels_with_team_names(["chan-1", "chan-gone"])

    assert got["chan-1"][1] == "Kernteam"
    assert got["chan-gone"][0].display_name == "Weg"
    assert got["chan-gone"][1] == "Oud"
    assert "/channels/chan-gone" in [p for p in seen if p.startswith("/channels/")]
    # The member channel must not also be fetched one-by-one.
    assert "/channels/chan-1" not in seen


@pytest.mark.asyncio
async def test_a_channel_that_cannot_be_resolved_is_omitted_not_raised():
    """A 403/404 on the fallback means "no label", not a failed page."""
    base = _collection_handler([_channel("chan-1")], [{"id": "team-1", "name": "kern"}])

    async def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/channels/chan-secret"):
            return httpx.Response(403, json={"message": "no permission"})
        return await base(request)

    transport, _ = _recording_transport(handler)
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)

    got = await client.get_channels_with_team_names(["chan-1", "chan-secret"])

    assert "chan-1" in got
    assert "chan-secret" not in got


@pytest.mark.asyncio
async def test_the_cache_outlives_the_client_instance():
    channels = [_channel("chan-1", team="team-a")]
    teams = [{"id": "team-a", "name": "kern", "display_name": "Kernteam"}]
    transport, seen = _recording_transport(_collection_handler(channels, teams))

    first = MattermostClient("https://mm.example.org", "tok", transport=transport)
    await first.get_channels_with_team_names(["chan-1"])
    calls_after_first = len(seen)

    # A fresh client is what every request gets (build_mm_client), which is
    # exactly why an instance-level cache never hit.
    second = MattermostClient("https://mm.example.org", "tok", transport=transport)
    got = await second.get_channels_with_team_names(["chan-1"])

    assert got["chan-1"][1] == "Kernteam"
    assert len(seen) == calls_after_first, f"second client re-fetched: {seen}"


@pytest.mark.asyncio
async def test_the_cache_is_keyed_on_the_server():
    """Two linked Mattermost servers can both have a channel id shaped alike;
    one must never answer for the other."""
    a_transport, _ = _recording_transport(
        _collection_handler(
            [_channel("chan-1", team="team-a", display="Van server A")],
            [{"id": "team-a", "name": "a-team"}],
        )
    )
    b_transport, _ = _recording_transport(
        _collection_handler(
            [_channel("chan-1", team="team-b", display="Van server B")],
            [{"id": "team-b", "name": "b-team"}],
        )
    )

    a = MattermostClient("https://a.example.org", "tok-a", transport=a_transport)
    b = MattermostClient("https://b.example.org", "tok-b", transport=b_transport)

    got_a = await a.get_channels_with_team_names(["chan-1"])
    got_b = await b.get_channels_with_team_names(["chan-1"])

    assert got_a["chan-1"][0].display_name == "Van server A"
    assert got_b["chan-1"][0].display_name == "Van server B"


@pytest.mark.asyncio
async def test_no_channel_ids_makes_no_requests():
    transport, seen = _recording_transport(_collection_handler([], []))
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)

    assert await client.get_channels_with_team_names([]) == {}
    assert seen == []


@pytest.mark.asyncio
async def test_401_raises_token_invalid():
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"message": "unauthorized"})

    transport, _ = _recording_transport(handler)
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)

    with pytest.raises(MattermostTokenInvalidError):
        await client.get_channels_with_team_names(["chan-1"])


@pytest.mark.asyncio
async def test_the_whole_listing_is_cached_not_only_what_was_asked_for():
    """One card's channel warms the rest: the next page draws from the same set,
    so a second resolve of a sibling channel must not go back to the server."""
    channels = [_channel(f"chan-{i}", team=f"team-{i}") for i in range(3)]
    teams = [{"id": f"team-{i}", "name": f"t{i}", "display_name": f"Team {i}"} for i in range(3)]
    transport, seen = _recording_transport(_collection_handler(channels, teams))
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)

    await client.get_channels_with_team_names(["chan-0"])
    calls = len(seen)

    got = await client.get_channels_with_team_names(["chan-1", "chan-2"])

    assert got["chan-1"][1] == "Team 1"
    assert got["chan-2"][1] == "Team 2"
    assert len(seen) == calls, f"siblings were re-fetched: {seen}"


@pytest.mark.asyncio
async def test_a_channel_created_after_the_cache_warmed_resolves_at_once():
    """The hour-long TTL must not delay a *new* channel or team. The cache is
    keyed per id, and one unknown id re-asks the listing - which has no cache of
    its own - so a card saved from a channel made a minute ago resolves on its
    first request. Only a renamed channel can serve a stale label."""
    channels = [_channel("chan-1", team="team-a")]
    teams = [{"id": "team-a", "name": "kern"}]
    transport, seen = _recording_transport(_collection_handler(channels, teams))
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)

    await client.get_channels_with_team_names(["chan-1"])
    warm = len(seen)

    # The user joins a brand-new channel on a brand-new team.
    channels.append(_channel("chan-new", team="team-new", display="Net gemaakt"))
    teams.append({"id": "team-new", "name": "nieuw", "display_name": "Nieuw Team"})

    got = await client.get_channels_with_team_names(["chan-1", "chan-new"])

    assert got["chan-new"][0].display_name == "Net gemaakt"
    assert got["chan-new"][1] == "Nieuw Team"
    assert len(seen) > warm, "the unknown id did not trigger a fresh listing"
    # Resolved from the listings, not from a per-channel fallback.
    assert not [p for p in seen if p.startswith("/channels/")]


@pytest.mark.asyncio
async def test_a_401_on_the_channel_fallback_surfaces_as_token_invalid():
    """An expired token must reach the user as a token problem, not as a card
    that silently lost its label."""
    base = _collection_handler([_channel("chan-1")], [{"id": "team-1", "name": "kern"}])

    async def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/channels/chan-gone"):
            return httpx.Response(401, json={"message": "unauthorized"})
        return await base(request)

    transport, _ = _recording_transport(handler)
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)

    with pytest.raises(MattermostTokenInvalidError):
        await client.get_channels_with_team_names(["chan-1", "chan-gone"])


@pytest.mark.asyncio
async def test_a_401_on_the_team_fallback_surfaces_as_token_invalid():
    channels = [_channel("chan-1", team="team-unlisted")]

    async def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path.endswith("/users/me/channels"):
            return httpx.Response(200, json=channels)
        if path.endswith("/users/me/teams"):
            return httpx.Response(200, json=[])
        if path.endswith("/teams/team-unlisted"):
            return httpx.Response(401, json={"message": "unauthorized"})
        raise AssertionError(f"unexpected request: {path}")

    transport, _ = _recording_transport(handler)
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)

    with pytest.raises(MattermostTokenInvalidError):
        await client.get_channels_with_team_names(["chan-1"])


@pytest.mark.asyncio
async def test_the_caches_are_bounded(monkeypatch):
    """Nothing evicts on TTL alone, so the size bound is what keeps a long-lived
    process from growing by every channel it ever saw."""
    monkeypatch.setattr("waggle.integrations.mattermost._CACHE_MAX_ENTRIES", 2)
    channels = [_channel(f"chan-{i}", team=f"team-{i}") for i in range(3)]
    teams = [{"id": f"team-{i}", "name": f"t{i}", "display_name": f"Team {i}"} for i in range(3)]
    transport, _ = _recording_transport(_collection_handler(channels, teams))
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)

    got = await client.get_channels_with_team_names(["chan-0", "chan-1", "chan-2"])

    # Still correct for this request - the bound drops cache, never an answer.
    assert len(got) == 3
    assert got["chan-2"][1] == "Team 2"

    from waggle.integrations.mattermost import _CHANNEL_CACHE, _TEAM_CACHE

    assert len(_CHANNEL_CACHE) <= 2
    assert len(_TEAM_CACHE) <= 2


@pytest.mark.asyncio
async def test_a_team_cached_for_a_permalink_still_labels_with_its_display_name():
    """Sync warms the cache through get_team_slug; the breadcrumb reading that
    same entry must get the display name, not the slug."""
    base = _collection_handler([_channel("chan-1", team="team-a")], [])

    async def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/teams/team-a"):
            return httpx.Response(
                200,
                json={
                    "id": "team-a",
                    "name": "digitale-overheid",
                    "display_name": "Digitale Overheid",
                },
            )
        return await base(request)

    transport, _ = _recording_transport(handler)
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)

    assert await client.get_team_slug("team-a") == "digitale-overheid"
    got = await client.get_channels_with_team_names(["chan-1"])
    assert got["chan-1"][1] == "Digitale Overheid"
    assert await client.get_team_slug("team-a") == "digitale-overheid"


@pytest.mark.asyncio
async def test_a_team_without_a_display_name_is_labelled_with_its_slug():
    transport, _ = _recording_transport(
        _collection_handler(
            [_channel("chan-1", team="team-a")],
            [{"id": "team-a", "name": "kern", "display_name": ""}],
        )
    )
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)

    got = await client.get_channels_with_team_names(["chan-1"])

    assert got["chan-1"][1] == "kern"


@pytest.mark.asyncio
async def test_an_unreadable_team_leaves_the_team_label_empty():
    """A team the user cannot read costs the crumb its team level, not the page."""
    channels = [_channel("chan-1", team="team-secret")]

    async def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path.endswith("/users/me/channels"):
            return httpx.Response(200, json=channels)
        if path.endswith("/users/me/teams"):
            return httpx.Response(200, json=[])
        if path.endswith("/teams/team-secret"):
            return httpx.Response(403, json={"message": "no permission"})
        raise AssertionError(f"unexpected request: {path}")

    transport, _ = _recording_transport(handler)
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)

    got = await client.get_channels_with_team_names(["chan-1"])

    assert got["chan-1"][0].display_name == "Kanaal 1"
    assert got["chan-1"][1] == ""


@pytest.mark.asyncio
async def test_a_dm_channel_resolves_with_an_empty_team():
    """D/G channels carry no team_id; the permalink layer handles that, and the
    resolver must not invent a team or make a /teams/ call for it."""
    channels = [_channel("chan-dm", team="", type_="D")]
    transport, seen = _recording_transport(_collection_handler(channels, []))
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)

    got = await client.get_channels_with_team_names(["chan-dm"])

    assert got["chan-dm"][0].type == "D"
    assert got["chan-dm"][1] == ""
    assert not [p for p in seen if p.startswith("/teams/")]
