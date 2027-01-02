"""Unit tests for MattermostClient.get_post / get_channel_posts."""

from __future__ import annotations

import httpx
import pytest

from waggle.integrations.mattermost import MattermostClient, MattermostTokenInvalidError


def _client(handler) -> MattermostClient:
    transport = httpx.MockTransport(handler)
    return MattermostClient(base_url="https://mm.example/api/v4", token="t", transport=transport)


@pytest.mark.asyncio
async def test_get_channel_posts_sends_collapsed_and_skip_thread_params():
    seen: dict[str, str] = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        seen.update(dict(request.url.params))
        return httpx.Response(200, json={"order": ["p2", "p1"], "posts": {}})

    out = await _client(handler).get_channel_posts("c1", before="p3", per_page=5)

    assert seen["before"] == "p3"
    assert seen["per_page"] == "5"
    assert seen["collapsedThreads"] == "true"
    assert seen["skipFetchThreads"] == "true"
    assert "after" not in seen
    assert out["order"] == ["p2", "p1"]


@pytest.mark.asyncio
async def test_get_channel_posts_after_only():
    seen: dict[str, str] = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        seen.update(dict(request.url.params))
        return httpx.Response(200, json={"order": [], "posts": {}})

    await _client(handler).get_channel_posts("c1", after="p3", per_page=5)

    assert seen["after"] == "p3"
    assert "before" not in seen


@pytest.mark.asyncio
async def test_get_channel_posts_newest_page_with_replies():
    seen: dict[str, str] = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        seen.update(dict(request.url.params))
        return httpx.Response(200, json={"order": [], "posts": {}})

    await _client(handler).get_channel_posts("c1", per_page=30, collapsed_threads=False)

    assert seen == {"per_page": "30", "skipFetchThreads": "true"}


@pytest.mark.asyncio
async def test_get_channel_posts_raises_on_401():
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={})

    with pytest.raises(MattermostTokenInvalidError):
        await _client(handler).get_channel_posts("c1", before="p3")


@pytest.mark.asyncio
async def test_get_channel_posts_returns_empty_shape_on_non_dict_body():
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=[])

    out = await _client(handler).get_channel_posts("c1", before="p3")

    assert out == {"order": [], "posts": {}}


@pytest.mark.asyncio
async def test_get_post_returns_raw_dict():
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"id": "p1", "channel_id": "c1", "message": "hi"})

    out = await _client(handler).get_post("p1")

    assert out["channel_id"] == "c1"


@pytest.mark.asyncio
async def test_get_post_returns_empty_dict_on_404():
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(404, json={})

    assert await _client(handler).get_post("gone") == {}


@pytest.mark.asyncio
async def test_get_post_returns_empty_dict_on_non_dict_body():
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=[])

    assert await _client(handler).get_post("p1") == {}


@pytest.mark.asyncio
async def test_get_post_raises_on_401():
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={})

    with pytest.raises(MattermostTokenInvalidError):
        await _client(handler).get_post("p1")


@pytest.mark.asyncio
async def test_list_new_posts_keeps_only_what_someone_wrote_since():
    seen: dict[str, str] = {}
    posts = [
        {"id": "new", "create_at": 600, "type": ""},
        {"id": "reply", "create_at": 601, "root_id": "old"},
        {"id": "old", "create_at": 400, "update_at": 700},
        {"id": "gone", "create_at": 602, "delete_at": 650},
        {"id": "copy", "create_at": 603, "original_id": "new"},
        {"id": "joined", "create_at": 604, "type": "system_add_to_channel"},
    ]

    async def handler(request: httpx.Request) -> httpx.Response:
        seen.update(dict(request.url.params))
        return httpx.Response(200, json={"order": [], "posts": {p["id"]: p for p in posts}})

    out = await _client(handler).list_new_posts("c1", 500)

    assert [p["id"] for p in out] == ["new", "reply"]
    assert seen == {"since": "500", "skipFetchThreads": "true"}


@pytest.mark.asyncio
async def test_list_new_posts_raises_on_401():
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={})

    with pytest.raises(MattermostTokenInvalidError):
        await _client(handler).list_new_posts("c1", 500)
