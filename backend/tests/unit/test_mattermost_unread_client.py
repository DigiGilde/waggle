"""Tests for the Postvak-related MattermostClient additions:
list_my_channel_memberships / get_unread_posts / list_unread_threads /
list_sidebar_categories / set_post_unread / mark_thread_read /
set_thread_following / set_channel_auto_follow_threads /
get_collapsed_threads_setting / get_user_preference / get_team_order, plus the
MMChannelBrief total_msg_count widening.
"""

from __future__ import annotations

import json

import httpx
import pytest
from structlog.testing import CapturingLogger

from waggle.integrations import mattermost
from waggle.integrations.mattermost import (
    MattermostClient,
    MattermostError,
    MattermostTokenInvalidError,
    MMChannelMembership,
    MMSidebarCategory,
    MMThreadSummary,
    _parse_channel_brief,
)


def _make_client(handler) -> MattermostClient:
    transport = httpx.MockTransport(handler)
    return MattermostClient("https://mm.example.org/api/v4", "tok", transport=transport)


# --------------------------------------------------------------------------- #
# list_my_channel_memberships
# --------------------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_list_my_channel_memberships_parses_counts_and_mute() -> None:
    captured: dict[str, object] = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        captured["method"] = request.method
        captured["url"] = str(request.url)
        return httpx.Response(
            200,
            json=[
                {
                    "channel_id": "c1",
                    "msg_count": 10,
                    "msg_count_root": 4,
                    "mention_count": 2,
                    "mention_count_root": 1,
                    "last_viewed_at": 1710,
                    "notify_props": {"mark_unread": "mention"},
                },
                {
                    "channel_id": "c2",
                    "msg_count": 3,
                    "msg_count_root": 3,
                    "mention_count": 0,
                    "mention_count_root": 0,
                    "last_viewed_at": 1720,
                    "notify_props": {"mark_unread": "all"},
                },
            ],
        )

    members = await _make_client(handler).list_my_channel_memberships()

    assert captured["method"] == "GET"
    assert captured["url"] == (
        "https://mm.example.org/api/v4/users/me/channel_members?page=0&per_page=200"
    )
    assert members == [
        MMChannelMembership(
            channel_id="c1",
            msg_count=10,
            msg_count_root=4,
            mention_count=2,
            mention_count_root=1,
            last_viewed_at_ms=1710,
            muted=True,
        ),
        MMChannelMembership(
            channel_id="c2",
            msg_count=3,
            msg_count_root=3,
            mention_count=0,
            mention_count_root=0,
            last_viewed_at_ms=1720,
            muted=False,
        ),
    ]


@pytest.mark.asyncio
async def test_list_my_channel_memberships_defaults_mute_false_without_notify_props() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=[{"channel_id": "c1"}])

    members = await _make_client(handler).list_my_channel_memberships()
    assert members[0].muted is False
    assert members[0].msg_count == 0
    assert members[0].last_viewed_at_ms == 0


@pytest.mark.asyncio
async def test_list_my_channel_memberships_reads_channel_auto_follow_threads() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json=[
                {"channel_id": "c1", "notify_props": {"channel_auto_follow_threads": "on"}},
                {"channel_id": "c2", "notify_props": {"channel_auto_follow_threads": "off"}},
                {"channel_id": "c3", "notify_props": "not a dict"},
            ],
        )

    members = await _make_client(handler).list_my_channel_memberships()
    assert [m.auto_follow_threads for m in members] == [True, False, False]


@pytest.mark.asyncio
async def test_list_my_channel_memberships_drops_malformed_rows() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=["not a dict", {"channel_id": ""}, {"no_id": True}])

    assert await _make_client(handler).list_my_channel_memberships() == []


@pytest.mark.asyncio
async def test_list_my_channel_memberships_non_list_body() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={})

    assert await _make_client(handler).list_my_channel_memberships() == []


@pytest.mark.asyncio
async def test_list_my_channel_memberships_walks_every_page() -> None:
    """Mattermost pages this endpoint at 60 by default; a user in more channels
    than one page silently loses the rest, and with it their whole Postvak."""
    rows = [{"channel_id": f"c{i}"} for i in range(250)]
    pages: list[tuple[str, str]] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        page = int(request.url.params.get("page", "0"))
        per_page = int(request.url.params.get("per_page", "60"))
        pages.append((request.url.params.get("page", ""), request.url.params.get("per_page", "")))
        start = page * per_page
        return httpx.Response(200, json=rows[start : start + per_page])

    members = await _make_client(handler).list_my_channel_memberships()

    assert [m.channel_id for m in members] == [r["channel_id"] for r in rows]
    assert len(pages) > 1


@pytest.mark.asyncio
async def test_list_my_channel_memberships_stops_when_paging_is_ignored() -> None:
    """Measured on a live server: /users/me/channels serves the full list
    whatever page you ask for. A walker that only stops on a short page would
    never terminate against that."""
    calls = 0

    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(200, json=[{"channel_id": f"c{i}"} for i in range(250)])

    members = await _make_client(handler).list_my_channel_memberships()

    assert len({m.channel_id for m in members}) == 250
    assert calls <= 3


def _capture_log(monkeypatch) -> CapturingLogger:
    cap = CapturingLogger()
    monkeypatch.setattr(mattermost, "log", cap)
    return cap


@pytest.mark.asyncio
async def test_list_my_channel_memberships_stops_at_the_page_cap(monkeypatch) -> None:
    """A server that keeps serving full pages of fresh rows must not be able to
    hold the poll open indefinitely - and the memberships it drops must not
    vanish without a trace."""
    cap = _capture_log(monkeypatch)
    calls = 0

    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        page = int(request.url.params.get("page", "0"))
        return httpx.Response(200, json=[{"channel_id": f"p{page}c{i}"} for i in range(200)])

    members = await _make_client(handler).list_my_channel_memberships()

    # 50 pages walked, plus the one past the cap that proves there is more.
    assert calls == 51
    assert len(members) == 50 * 200
    [call] = cap.calls
    assert call.method_name == "warning"
    assert call.args == ("mm_memberships_truncated",)
    assert call.kwargs == {"pages": 50, "memberships": 50 * 200}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "beyond",
    [[], [{"channel_id": "p0c0"}]],
    ids=["nothing past the cap", "only repeats past the cap"],
)
async def test_list_my_channel_memberships_ending_exactly_on_the_cap_is_silent(
    monkeypatch, beyond
) -> None:
    cap = _capture_log(monkeypatch)

    async def handler(request: httpx.Request) -> httpx.Response:
        page = int(request.url.params["page"])
        if page >= 50:
            return httpx.Response(200, json=beyond)
        return httpx.Response(200, json=[{"channel_id": f"p{page}c{i}"} for i in range(200)])

    members = await _make_client(handler).list_my_channel_memberships()

    assert len(members) == 50 * 200
    assert cap.calls == []


@pytest.mark.asyncio
async def test_list_my_channel_memberships_warns_only_on_the_cap(monkeypatch) -> None:
    cap = _capture_log(monkeypatch)
    rows = [{"channel_id": f"c{i}"} for i in range(250)]

    async def handler(request: httpx.Request) -> httpx.Response:
        start = int(request.url.params["page"]) * 200
        return httpx.Response(200, json=rows[start : start + 200])

    await _make_client(handler).list_my_channel_memberships()

    assert cap.calls == []


@pytest.mark.asyncio
async def test_list_my_channel_memberships_401() -> None:
    with pytest.raises(MattermostTokenInvalidError):
        await _make_client(lambda r: httpx.Response(401)).list_my_channel_memberships()


@pytest.mark.asyncio
async def test_list_my_channel_memberships_error_carries_status_code() -> None:
    with pytest.raises(MattermostError) as exc:
        await _make_client(lambda r: httpx.Response(500)).list_my_channel_memberships()
    assert exc.value.status_code == 500


# --------------------------------------------------------------------------- #
# get_unread_posts
# --------------------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_get_unread_posts_url_params_and_raw_result() -> None:
    captured: dict[str, object] = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        captured["method"] = request.method
        captured["url"] = str(request.url)
        return httpx.Response(200, json={"order": ["p1"], "posts": {"p1": {"id": "p1"}}})

    result = await _make_client(handler).get_unread_posts(
        "u1", "c1", limit_before=10, limit_after=20
    )

    assert captured["method"] == "GET"
    assert captured["url"] == (
        "https://mm.example.org/api/v4/users/u1/channels/c1/posts/unread"
        "?limit_before=10&limit_after=20"
    )
    assert result == {"order": ["p1"], "posts": {"p1": {"id": "p1"}}}


@pytest.mark.asyncio
async def test_get_unread_posts_defaults() -> None:
    captured: dict[str, object] = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        return httpx.Response(200, json={"order": [], "posts": {}})

    await _make_client(handler).get_unread_posts("u1", "c1")
    assert "limit_before=30" in str(captured["url"])
    assert "limit_after=30" in str(captured["url"])
    assert "collapsedThreads" not in str(captured["url"])


@pytest.mark.asyncio
async def test_get_unread_posts_collapsed_threads() -> None:
    captured: dict[str, object] = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        return httpx.Response(200, json={"order": [], "posts": {}})

    await _make_client(handler).get_unread_posts("u1", "c1", collapsed_threads=True)
    assert "collapsedThreads=true" in str(captured["url"])


@pytest.mark.asyncio
async def test_get_unread_posts_non_dict_body() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=["not", "a", "dict"])

    result = await _make_client(handler).get_unread_posts("u1", "c1")
    assert result == {"order": [], "posts": {}}


@pytest.mark.asyncio
async def test_get_unread_posts_401_and_error() -> None:
    with pytest.raises(MattermostTokenInvalidError):
        await _make_client(lambda r: httpx.Response(401)).get_unread_posts("u1", "c1")
    with pytest.raises(MattermostError) as exc:
        await _make_client(lambda r: httpx.Response(404)).get_unread_posts("u1", "c1")
    assert exc.value.status_code == 404


# --------------------------------------------------------------------------- #
# list_unread_threads
# --------------------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_list_unread_threads_parses_rows_and_total() -> None:
    captured: dict[str, object] = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        captured["method"] = request.method
        captured["url"] = str(request.url)
        return httpx.Response(
            200,
            json={
                "total_unread_threads": 2,
                "threads": [
                    {
                        "id": "t1",
                        "reply_count": 5,
                        "last_reply_at": 1000,
                        "last_viewed_at": 900,
                        "unread_replies": 3,
                        "unread_mentions": 1,
                        "is_urgent": True,
                        "post": {"channel_id": "c1"},
                    },
                    {
                        "id": "t2",
                        "reply_count": 1,
                        "last_reply_at": 500,
                        "last_viewed_at": 500,
                        "unread_replies": 0,
                        "unread_mentions": 0,
                        "post": {"channel_id": "c2"},
                    },
                ],
            },
        )

    threads, total = await _make_client(handler).list_unread_threads("u1", "t1")

    assert captured["method"] == "GET"
    assert captured["url"] == (
        "https://mm.example.org/api/v4/users/u1/teams/t1/threads?unread=true"
    )
    assert total == 2
    assert threads == [
        MMThreadSummary(
            id="t1",
            reply_count=5,
            last_reply_at_ms=1000,
            last_viewed_at_ms=900,
            unread_replies=3,
            unread_mentions=1,
            is_urgent=True,
            channel_id="c1",
        ),
        MMThreadSummary(
            id="t2",
            reply_count=1,
            last_reply_at_ms=500,
            last_viewed_at_ms=500,
            unread_replies=0,
            unread_mentions=0,
            is_urgent=False,
            channel_id="c2",
        ),
    ]


@pytest.mark.asyncio
async def test_list_unread_threads_drops_malformed_rows_and_missing_post() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "total_unread_threads": 0,
                "threads": [
                    "not a dict",
                    {"id": ""},
                    {"no_id": True},
                    {"id": "t1"},
                ],
            },
        )

    threads, total = await _make_client(handler).list_unread_threads("u1", "t1")
    assert total == 0
    assert len(threads) == 1
    assert threads[0].id == "t1"
    assert threads[0].channel_id == ""


@pytest.mark.asyncio
async def test_list_unread_threads_non_dict_body() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=[])

    threads, total = await _make_client(handler).list_unread_threads("u1", "t1")
    assert threads == []
    assert total == 0


@pytest.mark.asyncio
async def test_list_unread_threads_401_and_error() -> None:
    with pytest.raises(MattermostTokenInvalidError):
        await _make_client(lambda r: httpx.Response(401)).list_unread_threads("u1", "t1")
    with pytest.raises(MattermostError) as exc:
        await _make_client(lambda r: httpx.Response(503)).list_unread_threads("u1", "t1")
    assert exc.value.status_code == 503


# --------------------------------------------------------------------------- #
# list_sidebar_categories
# --------------------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_list_sidebar_categories_parses_rows() -> None:
    captured: dict[str, object] = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        captured["method"] = request.method
        captured["url"] = str(request.url)
        return httpx.Response(
            200,
            json={
                "categories": [
                    {
                        "id": "cat1",
                        "type": "channels",
                        "display_name": "Channels",
                        "muted": True,
                        "sorting": "manual",
                        "collapsed": True,
                        "channel_ids": ["c1", "c2"],
                    },
                    {
                        "id": "cat2",
                        "type": "favorites",
                        "display_name": "Favorites",
                        "channel_ids": [],
                    },
                ]
            },
        )

    cats = await _make_client(handler).list_sidebar_categories("u1", "t1")

    assert captured["method"] == "GET"
    assert captured["url"] == (
        "https://mm.example.org/api/v4/users/u1/teams/t1/channels/categories"
    )
    assert cats == [
        MMSidebarCategory(
            id="cat1",
            type="channels",
            display_name="Channels",
            muted=True,
            channel_ids=("c1", "c2"),
            team_id="t1",
            sorting="manual",
            collapsed=True,
        ),
        MMSidebarCategory(
            id="cat2",
            type="favorites",
            display_name="Favorites",
            muted=False,
            channel_ids=(),
            team_id="t1",
        ),
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("order", "expected"),
    [
        (["c", "a", "b"], ["c", "a", "b"]),
        # Unnamed categories follow in the listed order, unknown ids are ignored.
        (["c", "gone", 7, None], ["c", "a", "b"]),
        ([], ["a", "b", "c"]),
        (None, ["a", "b", "c"]),
        ("cab", ["a", "b", "c"]),
        ({"c": 0}, ["a", "b", "c"]),
    ],
)
async def test_list_sidebar_categories_follows_the_users_order(order, expected) -> None:
    body = {"categories": [{"id": "a"}, {"id": "b"}, {"id": "c"}], "order": order}
    client = _make_client(lambda r: httpx.Response(200, json=body))
    assert [c.id for c in await client.list_sidebar_categories("u1", "t1")] == expected


@pytest.mark.asyncio
async def test_list_sidebar_categories_coerces_fields_of_the_wrong_type() -> None:
    body = {"categories": [{"id": "a", "type": None, "display_name": 5, "sorting": ["x"]}]}
    client = _make_client(lambda r: httpx.Response(200, json=body))
    assert await client.list_sidebar_categories("u1", "t1") == [
        MMSidebarCategory(
            id="a", type="", display_name="", muted=False, channel_ids=(), team_id="t1"
        )
    ]


@pytest.mark.asyncio
async def test_list_sidebar_categories_drops_malformed_and_handles_missing_key() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"categories": ["nope", {"id": ""}, {"no_id": True}]})

    assert await _make_client(handler).list_sidebar_categories("u1", "t1") == []


@pytest.mark.asyncio
async def test_list_sidebar_categories_non_dict_body() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=[])

    assert await _make_client(handler).list_sidebar_categories("u1", "t1") == []


@pytest.mark.asyncio
async def test_list_sidebar_categories_401_and_error() -> None:
    with pytest.raises(MattermostTokenInvalidError):
        await _make_client(lambda r: httpx.Response(401)).list_sidebar_categories("u1", "t1")
    with pytest.raises(MattermostError) as exc:
        await _make_client(lambda r: httpx.Response(500)).list_sidebar_categories("u1", "t1")
    assert exc.value.status_code == 500


# --------------------------------------------------------------------------- #
# set_post_unread
# --------------------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_set_post_unread_sends_collapsed_threads_supported_body() -> None:
    captured: dict[str, object] = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        captured["method"] = request.method
        captured["url"] = str(request.url)
        captured["body"] = json.loads(request.content)
        return httpx.Response(200, json={})

    await _make_client(handler).set_post_unread("u1", "p1")

    assert captured["method"] == "POST"
    assert captured["url"] == "https://mm.example.org/api/v4/users/u1/posts/p1/set_unread"
    assert captured["body"] == {"collapsed_threads_supported": True}


@pytest.mark.asyncio
async def test_set_post_unread_401_and_error() -> None:
    with pytest.raises(MattermostTokenInvalidError):
        await _make_client(lambda r: httpx.Response(401)).set_post_unread("u1", "p1")
    with pytest.raises(MattermostError) as exc:
        await _make_client(lambda r: httpx.Response(404)).set_post_unread("u1", "p1")
    assert exc.value.status_code == 404


# --------------------------------------------------------------------------- #
# mark_thread_read
# --------------------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_mark_thread_read_url_and_method() -> None:
    captured: dict[str, object] = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        captured["method"] = request.method
        captured["url"] = str(request.url)
        return httpx.Response(200, json={})

    result = await _make_client(handler).mark_thread_read("u1", "t1", "th1", 1234)

    assert captured["method"] == "PUT"
    assert captured["url"] == (
        "https://mm.example.org/api/v4/users/u1/teams/t1/threads/th1/read/1234"
    )
    assert result is None


@pytest.mark.asyncio
async def test_mark_thread_read_401_and_error() -> None:
    with pytest.raises(MattermostTokenInvalidError):
        await _make_client(lambda r: httpx.Response(401)).mark_thread_read("u1", "t1", "th1", 1)
    with pytest.raises(MattermostError) as exc:
        await _make_client(lambda r: httpx.Response(500)).mark_thread_read("u1", "t1", "th1", 1)
    assert exc.value.status_code == 500


# --------------------------------------------------------------------------- #
# set_thread_following / set_channel_auto_follow_threads
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize(("following", "method"), [(True, "PUT"), (False, "DELETE")])
@pytest.mark.asyncio
async def test_set_thread_following_url_and_method(following: bool, method: str) -> None:
    captured: dict[str, object] = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        captured["method"] = request.method
        captured["url"] = str(request.url)
        return httpx.Response(200, json={"status": "OK"})

    await _make_client(handler).set_thread_following("u1", "t1", "th1", following=following)

    assert captured["method"] == method
    assert captured["url"] == (
        "https://mm.example.org/api/v4/users/u1/teams/t1/threads/th1/following"
    )


@pytest.mark.asyncio
async def test_set_thread_following_401_and_error() -> None:
    with pytest.raises(MattermostTokenInvalidError):
        await _make_client(lambda r: httpx.Response(401)).set_thread_following(
            "u1", "t1", "th1", following=True
        )
    with pytest.raises(MattermostError) as exc:
        await _make_client(lambda r: httpx.Response(403)).set_thread_following(
            "u1", "t1", "th1", following=False
        )
    assert exc.value.status_code == 403


@pytest.mark.parametrize(("enabled", "value"), [(True, "on"), (False, "off")])
@pytest.mark.asyncio
async def test_set_channel_auto_follow_threads_sends_only_that_prop(
    enabled: bool, value: str
) -> None:
    captured: dict[str, object] = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        captured["method"] = request.method
        captured["url"] = str(request.url)
        captured["body"] = json.loads(request.content)
        return httpx.Response(200, json={"status": "OK"})

    await _make_client(handler).set_channel_auto_follow_threads("u1", "c1", enabled=enabled)

    assert captured["method"] == "PUT"
    assert captured["url"] == "https://mm.example.org/api/v4/channels/c1/members/u1/notify_props"
    # Any other key would overwrite that notification setting of the user's.
    assert captured["body"] == {"channel_auto_follow_threads": value}


@pytest.mark.asyncio
async def test_set_channel_auto_follow_threads_401_and_error() -> None:
    with pytest.raises(MattermostTokenInvalidError):
        await _make_client(lambda r: httpx.Response(401)).set_channel_auto_follow_threads(
            "u1", "c1", enabled=True
        )
    with pytest.raises(MattermostError) as exc:
        await _make_client(lambda r: httpx.Response(500)).set_channel_auto_follow_threads(
            "u1", "c1", enabled=True
        )
    assert exc.value.status_code == 500


# --------------------------------------------------------------------------- #
# get_collapsed_threads_setting
# --------------------------------------------------------------------------- #


# --------------------------------------------------------------------------- #
# mark_channel_read
# --------------------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_mark_channel_read_sends_channel_id_and_collapsed_threads_supported() -> None:
    captured: dict[str, object] = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        captured["method"] = request.method
        captured["url"] = str(request.url)
        captured["body"] = json.loads(request.content)
        return httpx.Response(200, json={})

    result = await _make_client(handler).mark_channel_read("u1", "c1")

    assert captured["method"] == "POST"
    assert captured["url"] == "https://mm.example.org/api/v4/channels/members/u1/view"
    assert captured["body"] == {"channel_id": "c1", "collapsed_threads_supported": True}
    assert result is None


@pytest.mark.asyncio
async def test_mark_channel_read_401_and_error() -> None:
    with pytest.raises(MattermostTokenInvalidError):
        await _make_client(lambda r: httpx.Response(401)).mark_channel_read("u1", "c1")
    with pytest.raises(MattermostError) as exc:
        await _make_client(lambda r: httpx.Response(500)).mark_channel_read("u1", "c1")
    assert exc.value.status_code == 500


@pytest.mark.parametrize("value", ["disabled", "default_on", "default_off", "always_on"])
@pytest.mark.asyncio
async def test_get_collapsed_threads_setting_values(value: str) -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"CollapsedThreads": value})

    assert await _make_client(handler).get_collapsed_threads_setting() == value


@pytest.mark.asyncio
async def test_get_collapsed_threads_setting_absent_key_defaults_always_on() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={})

    assert await _make_client(handler).get_collapsed_threads_setting() == "always_on"


@pytest.mark.asyncio
async def test_get_collapsed_threads_setting_non_dict_body_defaults_always_on() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=["oops"])

    assert await _make_client(handler).get_collapsed_threads_setting() == "always_on"


@pytest.mark.asyncio
async def test_get_collapsed_threads_setting_401_and_error() -> None:
    with pytest.raises(MattermostTokenInvalidError):
        await _make_client(lambda r: httpx.Response(401)).get_collapsed_threads_setting()
    with pytest.raises(MattermostError) as exc:
        await _make_client(lambda r: httpx.Response(500)).get_collapsed_threads_setting()
    assert exc.value.status_code == 500


# --------------------------------------------------------------------------- #
# get_user_preference
# --------------------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_get_user_preference_returns_value_when_present() -> None:
    captured: dict[str, object] = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        captured["method"] = request.method
        captured["url"] = str(request.url)
        return httpx.Response(200, json={"value": "true"})

    value = await _make_client(handler).get_user_preference(
        "u1", "display_settings", "collapsed_reply_threads"
    )

    assert captured["method"] == "GET"
    assert captured["url"] == (
        "https://mm.example.org/api/v4/users/u1/preferences/display_settings/name/"
        "collapsed_reply_threads"
    )
    assert value == "true"


@pytest.mark.asyncio
async def test_get_user_preference_unset_400_returns_none() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(400, json={"id": "app.preference.get.app_error"})

    value = await _make_client(handler).get_user_preference("u1", "display_settings", "missing")
    assert value is None


@pytest.mark.asyncio
async def test_get_user_preference_non_dict_body_returns_none() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=["oops"])

    value = await _make_client(handler).get_user_preference("u1", "display", "pref")
    assert value is None


@pytest.mark.asyncio
async def test_get_user_preference_401_and_error() -> None:
    with pytest.raises(MattermostTokenInvalidError):
        await _make_client(lambda r: httpx.Response(401)).get_user_preference("u1", "d", "n")
    with pytest.raises(MattermostError) as exc:
        await _make_client(lambda r: httpx.Response(500)).get_user_preference("u1", "d", "n")
    assert exc.value.status_code == 500
    with pytest.raises(MattermostError) as exc:
        await _make_client(lambda r: httpx.Response(404)).get_user_preference("u1", "d", "n")
    assert exc.value.status_code == 404


# --------------------------------------------------------------------------- #
# get_team_order
# --------------------------------------------------------------------------- #

_T1, _T2 = "1" * 26, "2" * 26


@pytest.mark.asyncio
async def test_get_team_order_splits_the_preference() -> None:
    captured: dict[str, object] = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        captured["method"] = request.method
        captured["url"] = str(request.url)
        return httpx.Response(
            200,
            json=[
                "nope",
                {"category": "teams_order", "name": "other", "value": _T1},
                {"category": "teams_order", "name": "", "value": f"{_T2},{_T1}"},
            ],
        )

    assert await _make_client(handler).get_team_order("u1") == [_T2, _T1]
    assert captured["method"] == "GET"
    assert captured["url"] == "https://mm.example.org/api/v4/users/u1/preferences/teams_order"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (f"{_T2},{_T1},{_T2}", [_T2, _T1]),
        (f"short,{_T1},,{'A' * 26},../{_T2},{_T2}\n", [_T1]),
        ("", []),
        (None, []),
        ([_T1], []),
    ],
)
async def test_get_team_order_keeps_well_formed_ids_once(value, expected) -> None:
    body = [{"category": "teams_order", "name": "", "value": value}]
    client = _make_client(lambda r: httpx.Response(200, json=body))
    assert await client.get_team_order("u1") == expected


@pytest.mark.asyncio
@pytest.mark.parametrize("body", [{}, None, "x", [], [{"name": "other", "value": _T1}]])
async def test_get_team_order_of_an_unexpected_body_is_empty(body) -> None:
    # content, because httpx sends json=None as an empty body.
    client = _make_client(lambda r: httpx.Response(200, content=json.dumps(body)))
    assert await client.get_team_order("u1") == []


@pytest.mark.asyncio
async def test_get_team_order_404_401_and_error() -> None:
    assert await _make_client(lambda r: httpx.Response(404)).get_team_order("u1") == []
    with pytest.raises(MattermostTokenInvalidError):
        await _make_client(lambda r: httpx.Response(401)).get_team_order("u1")
    with pytest.raises(MattermostError) as exc:
        await _make_client(lambda r: httpx.Response(500, text="geheim")).get_team_order("u1")
    assert exc.value.status_code == 500
    assert "geheim" not in str(exc.value)


# --------------------------------------------------------------------------- #
# MMChannelBrief widening (total_msg_count / total_msg_count_root)
# --------------------------------------------------------------------------- #


def test_parse_channel_brief_reads_total_msg_counts() -> None:
    brief = _parse_channel_brief(
        {
            "id": "c1",
            "type": "O",
            "display_name": "General",
            "name": "general",
            "team_id": "t1",
            "total_msg_count": 42,
            "total_msg_count_root": 17,
        }
    )
    assert brief is not None
    assert brief.total_msg_count == 42
    assert brief.total_msg_count_root == 17


def test_parse_channel_brief_defaults_total_msg_counts_to_zero() -> None:
    brief = _parse_channel_brief({"id": "c1", "type": "O"})
    assert brief is not None
    assert brief.total_msg_count == 0
    assert brief.total_msg_count_root == 0


def test_mm_channel_brief_has_no_last_viewed_at_field() -> None:
    assert not hasattr(_parse_channel_brief({"id": "c1", "type": "O"}), "last_viewed_at")
