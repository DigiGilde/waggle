"""Tests for the new-message composer additions to MattermostClient:
list_my_teams / list_my_channels / list_my_channel_members / search_people /
is_team_member / create_direct_channel / build_channel_url, plus
MattermostError.status_code.
"""

from __future__ import annotations

from datetime import UTC, datetime

import httpx
import pytest

from waggle.integrations.mattermost import (
    MattermostClient,
    MattermostError,
    MattermostFileTooLargeError,
    MattermostTokenInvalidError,
)


def _make_client(handler) -> MattermostClient:
    transport = httpx.MockTransport(handler)
    return MattermostClient("https://mm.example.org/api/v4", "tok", transport=transport)


# --------------------------------------------------------------------------- #
# MattermostError.status_code
# --------------------------------------------------------------------------- #


def test_error_status_code_defaults_none_and_roundtrips() -> None:
    assert MattermostError("boom").status_code is None
    assert MattermostError("boom", status_code=404).status_code == 404
    assert MattermostFileTooLargeError("too big").status_code == 413
    assert MattermostTokenInvalidError("nope").status_code is None


@pytest.mark.asyncio
async def test_create_post_error_carries_status_code() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(403, json={"message": "forbidden"})

    client = _make_client(handler)
    with pytest.raises(MattermostError) as exc:
        await client.create_post(channel_id="c1", message="hi")
    assert exc.value.status_code == 403


@pytest.mark.asyncio
async def test_create_post_forwards_pending_post_id() -> None:
    captured: dict[str, object] = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        import json

        captured.update(json.loads(request.content))
        return httpx.Response(201, json={"id": "p1", "channel_id": "c1", "user_id": "u1"})

    await _make_client(handler).create_post(channel_id="c1", message="hi", pending_post_id="ppid-9")
    assert captured["pending_post_id"] == "ppid-9"


@pytest.mark.asyncio
async def test_create_post_omits_pending_post_id_when_absent() -> None:
    captured: dict[str, object] = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        import json

        captured.update(json.loads(request.content))
        return httpx.Response(201, json={"id": "p1", "channel_id": "c1", "user_id": "u1"})

    await _make_client(handler).create_post(channel_id="c1", message="hi")
    assert "pending_post_id" not in captured


def _channel_posts(*posts: dict) -> MattermostClient:
    async def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path.endswith("/channels/c1/posts")
        assert request.url.params["since"] == "1767225600000"
        return httpx.Response(
            200, json={"order": [p["id"] for p in posts], "posts": {p["id"]: p for p in posts}}
        )

    return _make_client(handler)


def _post(post_id: str, marker: str | None = None, **extra) -> dict:
    props = {"waggle_post_id": marker} if marker else {}
    return {"id": post_id, "channel_id": "c1", "user_id": "u1", "props": props, **extra}


_SINCE = datetime(2026, 1, 1, tzinfo=UTC)


@pytest.mark.asyncio
async def test_create_post_stores_the_marker_on_the_post() -> None:
    captured: dict[str, object] = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        import json

        captured.update(json.loads(request.content))
        return httpx.Response(201, json={"id": "p1", "channel_id": "c1", "user_id": "u1"})

    await _make_client(handler).create_post(channel_id="c1", message="hi", marker="m-1")
    assert captured["props"] == {"waggle_post_id": "m-1"}


@pytest.mark.asyncio
async def test_find_marked_post_skips_other_posts_and_old_versions() -> None:
    client = _channel_posts(
        _post("other"),
        _post("another", "m-2"),
        _post("old-version", "m-1", original_id="p1"),
        _post("p1", "m-1", root_id="r1", update_at=7),
    )
    post = await client.find_marked_post("c1", "m-1", since=_SINCE)
    assert post is not None
    assert (post.id, post.root_id, post.update_at_ms) == ("p1", "r1", 7)
    assert await client.find_marked_post("c1", "m-3", since=_SINCE) is None


@pytest.mark.asyncio
async def test_find_marked_post_does_not_call_a_cut_off_answer_a_no() -> None:
    client = _channel_posts(*[_post(f"p{i}") for i in range(1000)])
    with pytest.raises(MattermostError):
        await client.find_marked_post("c1", "m-1", since=_SINCE)


@pytest.mark.asyncio
async def test_find_marked_post_raises_on_a_refusal() -> None:
    for status, error in ((401, MattermostTokenInvalidError), (403, httpx.HTTPStatusError)):

        async def handler(request: httpx.Request, status=status) -> httpx.Response:
            return httpx.Response(status)

        with pytest.raises(error):
            await _make_client(handler).find_marked_post("c1", "m-1", since=_SINCE)


@pytest.mark.asyncio
async def test_upload_file_error_carries_status_code() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, text="oops")

    client = _make_client(handler)
    with pytest.raises(MattermostError) as exc:
        await client.upload_file(channel_id="c1", filename="a.txt", content=b"x")
    assert exc.value.status_code == 500


# --------------------------------------------------------------------------- #
# list_my_teams
# --------------------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_list_my_teams_parses_and_skips_junk() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/v4/users/me/teams"
        return httpx.Response(
            200,
            json=[
                {"id": "t1", "name": "dev", "display_name": "Dev Team"},
                "not-a-dict",
                {"name": "no-id"},
                {"id": "t2", "name": "ops", "display_name": "Ops"},
            ],
        )

    teams = await _make_client(handler).list_my_teams()
    assert [(t.id, t.name, t.display_name) for t in teams] == [
        ("t1", "dev", "Dev Team"),
        ("t2", "ops", "Ops"),
    ]


@pytest.mark.asyncio
async def test_list_my_teams_401_and_500() -> None:
    async def unauth(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401)

    with pytest.raises(MattermostTokenInvalidError):
        await _make_client(unauth).list_my_teams()

    async def boom(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500)

    with pytest.raises(MattermostError) as exc:
        await _make_client(boom).list_my_teams()
    assert exc.value.status_code == 500


@pytest.mark.asyncio
async def test_list_my_teams_non_list_payload() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"unexpected": True})

    assert await _make_client(handler).list_my_teams() == []


# --------------------------------------------------------------------------- #
# list_my_channels
# --------------------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_list_my_channels_parses_fields() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/v4/users/me/channels"
        return httpx.Response(
            200,
            json=[
                {
                    "id": "c1",
                    "type": "O",
                    "display_name": "Town Square",
                    "name": "town-square",
                    "team_id": "t1",
                    "last_post_at": 1700,
                    "delete_at": 0,
                },
                {"id": "d1", "type": "D", "display_name": "", "name": "u1__u2"},
                "junk",
                {"no": "id"},
            ],
        )

    chans = await _make_client(handler).list_my_channels()
    assert [c.id for c in chans] == ["c1", "d1"]
    c1 = chans[0]
    assert (c1.type, c1.display_name, c1.team_id, c1.last_post_at) == (
        "O",
        "Town Square",
        "t1",
        1700,
    )
    # D channel: team_id defaults to "" and numeric fields to 0.
    d1 = chans[1]
    assert (d1.type, d1.team_id, d1.last_post_at, d1.delete_at) == ("D", "", 0, 0)


@pytest.mark.asyncio
async def test_list_my_channels_401_and_error() -> None:
    with pytest.raises(MattermostTokenInvalidError):
        await _make_client(lambda r: httpx.Response(401)).list_my_channels()
    with pytest.raises(MattermostError) as exc:
        await _make_client(lambda r: httpx.Response(503)).list_my_channels()
    assert exc.value.status_code == 503


@pytest.mark.asyncio
async def test_list_my_channels_non_list_payload() -> None:
    assert await _make_client(lambda r: httpx.Response(200, json={})).list_my_channels() == []


# --------------------------------------------------------------------------- #
# list_my_channel_members
# --------------------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_list_my_channel_members_maps_last_viewed() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/v4/users/me/channel_members"
        return httpx.Response(
            200,
            json=[
                {"channel_id": "c1", "last_viewed_at": 1710},
                {"channel_id": "c2"},  # missing -> 0
                "junk",
                {"no": "channel"},
            ],
        )

    members = await _make_client(handler).list_my_channel_members()
    assert members == {"c1": 1710, "c2": 0}


@pytest.mark.asyncio
async def test_list_my_channel_members_401_and_error_and_non_list() -> None:
    with pytest.raises(MattermostTokenInvalidError):
        await _make_client(lambda r: httpx.Response(401)).list_my_channel_members()
    with pytest.raises(MattermostError) as exc:
        await _make_client(lambda r: httpx.Response(500)).list_my_channel_members()
    assert exc.value.status_code == 500
    assert (
        await _make_client(lambda r: httpx.Response(200, json={})).list_my_channel_members() == {}
    )


# --------------------------------------------------------------------------- #
# search_people
# --------------------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_search_people_server_wide_body_and_parse() -> None:
    captured: dict[str, object] = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/v4/users/search"
        import json

        captured.update(json.loads(request.content))
        return httpx.Response(
            200,
            json=[
                {"id": "u1", "username": "sam", "first_name": "Sam", "last_name": "Vega"},
                {"id": "u2", "username": "noor"},
            ],
        )

    people = await _make_client(handler).search_people("sa", limit=20)
    assert captured == {"term": "sa", "limit": 20, "allow_inactive": False}
    assert [p.id for p in people] == ["u1", "u2"]
    assert people[0].display_name == "Sam Vega"


@pytest.mark.asyncio
async def test_search_people_team_scoped_adds_team_id_and_slices() -> None:
    captured: dict[str, object] = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        import json

        captured.update(json.loads(request.content))
        return httpx.Response(
            200,
            json=[{"id": f"u{i}", "username": f"u{i}"} for i in range(5)],
        )

    people = await _make_client(handler).search_people("x", team_id="t1", limit=2)
    assert captured["team_id"] == "t1"
    assert len(people) == 2


@pytest.mark.asyncio
async def test_search_people_401_and_error() -> None:
    with pytest.raises(MattermostTokenInvalidError):
        await _make_client(lambda r: httpx.Response(401)).search_people("x")
    with pytest.raises(MattermostError) as exc:
        await _make_client(lambda r: httpx.Response(400)).search_people("x")
    assert exc.value.status_code == 400


# --------------------------------------------------------------------------- #
# is_team_member
# --------------------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_is_team_member_true_false_paths() -> None:
    async def member(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/v4/teams/t1/members/u1"
        return httpx.Response(200, json={"team_id": "t1", "user_id": "u1", "delete_at": 0})

    assert await _make_client(member).is_team_member("t1", "u1") is True

    async def former(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"delete_at": 1700})

    assert await _make_client(former).is_team_member("t1", "u1") is False

    assert await _make_client(lambda r: httpx.Response(404)).is_team_member("t1", "u1") is False


@pytest.mark.asyncio
async def test_is_team_member_401_and_error() -> None:
    with pytest.raises(MattermostTokenInvalidError):
        await _make_client(lambda r: httpx.Response(401)).is_team_member("t1", "u1")
    with pytest.raises(MattermostError) as exc:
        await _make_client(lambda r: httpx.Response(500)).is_team_member("t1", "u1")
    assert exc.value.status_code == 500


# --------------------------------------------------------------------------- #
# create_direct_channel
# --------------------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_create_direct_channel_posts_array_and_returns_channel() -> None:
    captured: dict[str, object] = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/v4/channels/direct"
        import json

        captured["body"] = json.loads(request.content)
        return httpx.Response(
            201, json={"id": "dm1", "name": "u1__u2", "display_name": "", "type": "D"}
        )

    ch = await _make_client(handler).create_direct_channel("u1", "u2")
    assert captured["body"] == ["u1", "u2"]
    assert (ch.id, ch.type, ch.team_id) == ("dm1", "D", "")


@pytest.mark.asyncio
async def test_create_direct_channel_401_and_error() -> None:
    with pytest.raises(MattermostTokenInvalidError):
        await _make_client(lambda r: httpx.Response(401)).create_direct_channel("u1", "u2")
    with pytest.raises(MattermostError) as exc:
        await _make_client(lambda r: httpx.Response(403)).create_direct_channel("u1", "u2")
    assert exc.value.status_code == 403


# --------------------------------------------------------------------------- #
# build_channel_url
# --------------------------------------------------------------------------- #


def test_build_channel_url_is_mms_own_channel_form() -> None:
    client = _make_client(lambda r: httpx.Response(200))
    assert (
        client.build_channel_url("acme", "general")
        == "https://mm.example.org/acme/channels/general"
    )


def test_build_channel_url_tolerates_a_trailing_slash_on_the_base_url() -> None:
    client = MattermostClient("https://mm.example.org/api/v4/", "tok")
    assert (
        client.build_channel_url("acme", "general")
        == "https://mm.example.org/acme/channels/general"
    )
