"""The process-level custom emoji cache on MattermostClient: its key, the lock
that makes concurrent misses share one fetch, its bound and its reset."""

from __future__ import annotations

import asyncio

import httpx
import pytest

import waggle.integrations.mattermost as mm_module
from waggle.integrations.mattermost import MattermostClient, reset_custom_emoji_cache

_BASE = "https://mm.example.org/api/v4"
_TOKEN = "tok"


def _client(handler, *, token: str = _TOKEN, base_url: str = _BASE) -> MattermostClient:
    return MattermostClient(base_url, token, transport=httpx.MockTransport(handler))


def _listing(*names: str) -> httpx.Response:
    return httpx.Response(200, json=[{"id": f"id{n}", "name": n} for n in names])


async def test_concurrent_misses_share_one_fetch() -> None:
    requests: list[httpx.Request] = []
    release = asyncio.Event()

    async def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        await release.wait()
        return _listing("partyparrot")

    waiting = [asyncio.create_task(_client(handler).list_custom_emoji()) for _ in range(5)]
    await asyncio.sleep(0.01)
    release.set()

    assert await asyncio.gather(*waiting) == [["partyparrot"]] * 5
    assert len(requests) == 1
    assert mm_module._CUSTOM_EMOJI_LOCKS == {}


async def test_a_failed_fill_leaves_the_waiters_to_try_again() -> None:
    answers = [httpx.Response(500, text="boom"), _listing("shipit")]
    release = asyncio.Event()

    async def handler(request: httpx.Request) -> httpx.Response:
        await release.wait()
        return answers.pop(0)

    first = asyncio.create_task(_client(handler).list_custom_emoji())
    second = asyncio.create_task(_client(handler).list_custom_emoji())
    await asyncio.sleep(0.01)
    release.set()

    with pytest.raises(mm_module.MattermostError):
        await first
    assert await second == ["shipit"]
    assert mm_module._CUSTOM_EMOJI_LOCKS == {}


@pytest.mark.parametrize(
    "other", [{"token": "other-token"}, {"base_url": "https://other.example.org/api/v4"}]
)
async def test_the_cache_is_per_token_and_server(other) -> None:
    hits: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        hits.append(str(request.url))
        return _listing(f"e{len(hits)}")

    assert await _client(handler).list_custom_emoji() == ["e1"]
    assert await _client(handler, **other).list_custom_emoji() == ["e2"]
    assert await _client(handler).list_custom_emoji() == ["e1"]
    assert len(hits) == 2


async def test_the_cache_key_carries_no_token() -> None:
    await _client(lambda r: _listing("shipit"), token="secret-token-value").list_custom_emoji()

    ((scope, base_url),) = mm_module._CUSTOM_EMOJI_CACHE
    assert "secret-token-value" not in scope
    assert base_url == _BASE


async def test_the_cache_is_bounded_in_accounts(monkeypatch) -> None:
    monkeypatch.setattr(mm_module, "_CUSTOM_EMOJI_MAX_ACCOUNTS", 2)

    for token in ("a", "b", "c"):
        await _client(lambda r: _listing("shipit"), token=token).list_custom_emoji()

    assert len(mm_module._CUSTOM_EMOJI_CACHE) == 1


async def test_reset_drops_the_lists_and_the_locks() -> None:
    await _client(lambda r: _listing("shipit")).list_custom_emoji()
    mm_module._CUSTOM_EMOJI_LOCKS[("x", "y")] = asyncio.Lock()

    reset_custom_emoji_cache()

    assert mm_module._CUSTOM_EMOJI_CACHE == {}
    assert mm_module._CUSTOM_EMOJI_LOCKS == {}
