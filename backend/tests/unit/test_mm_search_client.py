"""Unit tests for MattermostClient.search_posts, and for the cap on the
one-by-one channel and team lookups that a page of search hits relies on."""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest

from waggle.integrations.mattermost import (
    MattermostClient,
    MattermostError,
    MattermostTokenInvalidError,
)


def _client(handler) -> MattermostClient:
    transport = httpx.MockTransport(handler)
    return MattermostClient(base_url="https://mm.example/api/v4", token="t", transport=transport)


async def test_search_posts_sends_the_query_in_the_body():
    seen: list[httpx.Request] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"order": ["p2", "p1"], "posts": {}})

    out = await _client(handler).search_posts(
        '"café überall" -don\'t  from:sam',
        is_or_search=True,
        time_zone_offset=-18000,
        include_deleted_channels=False,
    )

    (request,) = seen
    assert (request.method, str(request.url)) == (
        "POST",
        "https://mm.example/api/v4/posts/search",
    )
    assert json.loads(request.content) == {
        "terms": '"café überall" -don\'t  from:sam',
        "is_or_search": True,
        "time_zone_offset": -18000,
        "include_deleted_channels": False,
    }
    assert request.extensions["timeout"]["read"] == 15.0
    assert out["order"] == ["p2", "p1"]


async def test_search_posts_defaults():
    seen: dict[str, Any] = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        seen.update(json.loads(request.content))
        return httpx.Response(200, json={"order": [], "posts": {}})

    await _client(handler).search_posts("overleg")

    assert seen == {
        "terms": "overleg",
        "is_or_search": False,
        "time_zone_offset": 0,
        "include_deleted_channels": True,
    }


async def test_search_posts_raises_on_401():
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={})

    with pytest.raises(MattermostTokenInvalidError, match="unauthorized"):
        await _client(handler).search_posts("overleg")


@pytest.mark.parametrize("status", [400, 429, 500])
async def test_search_posts_names_only_the_status_of_a_failure(status):
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(status, json={"message": "bad terms: geheim"})

    with pytest.raises(MattermostError) as caught:
        await _client(handler).search_posts("geheim")

    assert str(caught.value) == f"post search failed: HTTP {status}"
    assert caught.value.status_code == status


@pytest.mark.parametrize("content", [b"[]", b"null", b"<html>inloggen</html>", b"", b"\xff"])
async def test_search_posts_reads_a_non_object_answer_as_empty(content):
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=content)

    assert await _client(handler).search_posts("overleg") == {"order": [], "posts": {}}


@pytest.mark.parametrize(
    ("kwargs", "query"), [({}, ""), ({"include_deleted": True}, "include_deleted=true")]
)
async def test_list_my_channels_asks_for_archived_channels_only_on_request(kwargs, query):
    seen: list[httpx.Request] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json=[])

    await _client(handler).list_my_channels(**kwargs)

    assert [(r.url.path, r.url.query.decode()) for r in seen] == [
        ("/api/v4/users/me/channels", query)
    ]


def _unlisted_handler(seen: list[str]):
    """A server that lists no channel and no team, but describes each by id."""

    async def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path.removeprefix("/api/v4")
        seen.append(path)
        if path in ("/users/me/channels", "/users/me/teams"):
            return httpx.Response(200, json=[])
        _, kind, item = path.split("/")
        body = {"id": item, "name": item, "display_name": item.upper()}
        if kind == "channels":
            body |= {"type": "O", "team_id": item.replace("c", "t")}
        return httpx.Response(200, json=body)

    return handler


async def test_single_fetches_stop_at_the_cap_for_channels():
    seen: list[str] = []

    got = await _client(_unlisted_handler(seen)).get_channels_with_team_names(
        [f"c{i}" for i in range(8)], max_single_fetches=3
    )

    assert len(got) == 3
    assert len([p for p in seen if p.startswith("/channels/")]) == 3


async def test_single_fetches_stop_at_the_cap_for_teams():
    seen: list[str] = []
    unlisted = _unlisted_handler(seen)

    async def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/users/me/channels"):
            return httpx.Response(
                200,
                json=[
                    {
                        "id": f"c{i}",
                        "name": "n",
                        "display_name": "N",
                        "type": "O",
                        "team_id": f"t{i}",
                    }
                    for i in range(8)
                ],
            )
        return await unlisted(request)

    got = await _client(handler).get_channels_with_team_names(
        [f"c{i}" for i in range(8)], max_single_fetches=3
    )

    assert len(got) == 8
    assert len([p for p in seen if p.startswith("/teams/")]) == 3
    assert sorted(team for _, team in got.values()) == [""] * 5 + ["T0", "T1", "T2"]


async def test_without_a_cap_every_channel_and_team_is_fetched():
    seen: list[str] = []

    got = await _client(_unlisted_handler(seen)).get_channels_with_team_names(
        [f"c{i}" for i in range(8)]
    )

    assert {cid: team for cid, (_, team) in got.items()} == {f"c{i}": f"T{i}" for i in range(8)}
    assert len([p for p in seen if p.startswith(("/channels/", "/teams/"))]) == 16
