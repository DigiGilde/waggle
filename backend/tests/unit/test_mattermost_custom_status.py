"""The custom status calls, against the answers a Mattermost 12.2.1 server gave."""

from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime

import httpx
import pytest

from waggle.integrations.mattermost import (
    MattermostClient,
    MattermostEmojiNotFoundError,
    MattermostError,
    MattermostTokenInvalidError,
    MMCustomStatus,
    parse_custom_status,
)

NOW = datetime(2026, 12, 24, 12, 0, tzinfo=UTC)


def _client(handler) -> MattermostClient:
    client = MattermostClient("https://mm.example/api/v4", "tok")

    def make(timeout: float = 30.0) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            base_url="https://mm.example/api/v4", transport=httpx.MockTransport(handler)
        )

    client._client = make  # type: ignore[method-assign]
    return client


def _raw(**over: str) -> str:
    return json.dumps(
        {
            "emoji": "palm_tree",
            "text": "Vakantie",
            "duration": "",
            "expires_at": "0001-01-01T00:00:00Z",
        }
        | over
    )


def test_no_end_is_the_zero_time() -> None:
    assert parse_custom_status(_raw(), NOW) == MMCustomStatus("palm_tree", "Vakantie", None)


def test_an_end_is_read_with_its_offset() -> None:
    status = parse_custom_status(_raw(expires_at="2027-01-04T09:00:00+01:00"), NOW)
    assert status is not None
    assert status.expires_at == datetime(2027, 1, 4, 8, 0, tzinfo=UTC)


def test_an_end_without_a_zone_is_utc() -> None:
    status = parse_custom_status(_raw(expires_at="2027-01-04T09:00:00"), NOW)
    assert status is not None
    assert status.expires_at == datetime(2027, 1, 4, 9, 0, tzinfo=UTC)


def test_the_server_keeps_an_expired_status_around() -> None:
    assert parse_custom_status(_raw(expires_at="2026-12-24T12:00:00Z"), NOW) is None


def test_an_unreadable_end_counts_as_none() -> None:
    assert parse_custom_status(_raw(expires_at="morgen"), NOW) == MMCustomStatus(
        "palm_tree", "Vakantie", None
    )


@pytest.mark.parametrize("raw", [None, "", 3, "{", "[]", _raw(emoji="", text="")])
def test_nothing_set(raw: object) -> None:
    assert parse_custom_status(raw, NOW) is None


async def test_get_reads_the_props_of_me() -> None:
    def handler(req: httpx.Request) -> httpx.Response:
        assert (req.method, req.url.path) == ("GET", "/api/v4/users/me")
        return httpx.Response(200, json={"id": "u", "props": {"customStatus": _raw()}})

    assert await _client(handler).get_custom_status() == MMCustomStatus("palm_tree", "Vakantie")


@pytest.mark.parametrize("body", [{"id": "u", "props": None}, {"id": "u"}, []])
async def test_get_without_props(body: object) -> None:
    client = _client(lambda _req: httpx.Response(200, json=body))
    assert await client.get_custom_status() is None


async def test_get_a_page_instead_of_json() -> None:
    client = _client(lambda _req: httpx.Response(200, text="<h1>Onderhoud</h1>"))
    with pytest.raises(MattermostError):
        await client.get_custom_status()


async def test_set() -> None:
    bodies: list[dict] = []

    def handler(req: httpx.Request) -> httpx.Response:
        assert (req.method, req.url.path) == ("PUT", "/api/v4/users/me/status/custom")
        bodies.append(json.loads(req.content))
        return httpx.Response(200, json={"status": "OK"})

    client = _client(handler)
    await client.set_custom_status("house", "Thuis")
    assert bodies == [{"emoji": "house", "text": "Thuis"}]


async def test_set_tells_an_unknown_emoji_apart() -> None:
    error = {"id": "api.custom_status.set_custom_statuses.emoji_not_found", "message": "geheim"}
    client = _client(lambda _req: httpx.Response(400, json=error))
    with pytest.raises(MattermostEmojiNotFoundError) as exc:
        await client.set_custom_status("facepalm", "x")
    assert exc.value.status_code == 400
    assert "geheim" not in str(exc.value)


@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(400, json={"id": "api.context.invalid_body_param.app_error"}),
        httpx.Response(400, json=["x"]),
        httpx.Response(400, text="<html>"),
        httpx.Response(501, json={"id": "api.custom_status.disabled"}),
    ],
)
async def test_set_passes_other_refusals_on(response: httpx.Response) -> None:
    client = _client(lambda _req: response)
    with pytest.raises(MattermostError) as exc:
        await client.set_custom_status("house", "x")
    assert not isinstance(exc.value, MattermostEmojiNotFoundError)
    assert exc.value.status_code == response.status_code


async def test_clear() -> None:
    def handler(req: httpx.Request) -> httpx.Response:
        assert (req.method, req.url.path) == ("DELETE", "/api/v4/users/me/status/custom")
        return httpx.Response(200, json={"status": "OK"})

    await _client(handler).clear_custom_status()


@pytest.mark.parametrize(("code", "error"), [(401, MattermostTokenInvalidError), (500, None)])
async def test_failures(code: int, error: type[Exception] | None) -> None:
    client = _client(lambda _req: httpx.Response(code, json={}))
    for call in (
        client.get_custom_status(),
        client.set_custom_status("house", "x"),
        client.clear_custom_status(),
    ):
        with pytest.raises(MattermostError) as exc:
            await call
        assert isinstance(exc.value, MattermostTokenInvalidError) is (error is not None)


async def test_a_dripping_answer_is_cut_off(monkeypatch) -> None:
    monkeypatch.setattr("waggle.integrations.mattermost._STATUS_DEADLINE", 0.01)

    async def slow(_request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(5)
        return httpx.Response(200)

    with pytest.raises(httpx.ReadTimeout):
        await _client(slow).set_custom_status("palm_tree", "Vakantie")
