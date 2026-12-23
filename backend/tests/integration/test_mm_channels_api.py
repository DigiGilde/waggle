"""Integration tests for the channel page router, /api/mm/channels and /api/mm/sidebar.

A channel_id in a request is untrusted, so the security cases assert on the
recorded Mattermost calls rather than on the status code alone. The same record
proves the other promise of this router: opening a channel never moves a read
cursor.

The process-level channel cache is keyed per token and server. Every test here
links the same ones, so they share its entries. Conftest resets it between tests.
"""

from __future__ import annotations

import asyncio
import uuid
from typing import Any

import httpx
import pytest
from structlog.testing import CapturingLogger

from waggle.api import mm_channels
from waggle.config import get_settings
from waggle.crypto import encrypt_token
from waggle.integrations.mattermost import (
    MattermostClient,
    MattermostError,
    MattermostTokenInvalidError,
    MMChannel,
    MMChannelBrief,
    MMChannelMembership,
    MMSidebarCategory,
    MMTeam,
    MMUser,
    MMUserAutocomplete,
)
from waggle.mm_errors import RECONNECT_REQUIRED_DETAIL
from waggle.models import ConnectedAccount, User
from waggle.services import mm_targets_service


@pytest.fixture(autouse=True)
def _clear_target_cache(user_id):
    """Group names sit in the composer's cache, which outlives a request."""
    mm_targets_service.invalidate(user_id)
    yield
    mm_targets_service.invalidate(user_id)


def _id(prefix: str) -> str:
    """A 26-char lowercase-alphanumeric id, the shape MM uses."""
    return (prefix + "0" * 26)[:26]


ME = _id("me")
OTHER = _id("other")
GROUPMATE = _id("mate")
TEAM = _id("team")
TEAM_GONE = _id("teamgone")
C_OPEN = _id("copen")
C_DM = _id("cdm")
C_GROUP = _id("cgrp")
C_ARCHIVED = _id("carch")
C_TEAMLESS = _id("cteamless")
C_ODD = _id("codd")
C_FOREIGN = _id("cforeign")
P1 = _id("p1")
P2 = _id("p2")
P3 = _id("p3")
P4 = _id("p4")
P5 = _id("p5")

# Every way this router could move a read cursor, were it ever to try.
CURSOR_WRITERS = (
    "get_unread_posts",
    "set_post_unread",
    "mark_channel_read",
    "mark_thread_read",
    "set_thread_following",
)


async def _seed_account(session, user_id, *, owner_id=None) -> ConnectedAccount:
    secret = get_settings().secret_key.get_secret_value()
    account = ConnectedAccount(
        user_id=owner_id or user_id,
        provider="mattermost",
        base_url="https://mm.example/api/v4",
        token_encrypted=encrypt_token("valid-mm-token", secret),
        meta={"user_id": ME},
        status="ok",
    )
    session.add(account)
    await session.commit()
    return account


def _post(pid: str, create_at: int, *, channel_id: str = C_OPEN, **extra: Any) -> dict[str, Any]:
    return {
        "id": pid,
        "channel_id": channel_id,
        "user_id": OTHER,
        "message": pid,
        "create_at": create_at,
        "root_id": "",
        "metadata": {},
        **extra,
    }


def _page(posts: list[dict[str, Any]], *, prev: str = "", next_: str = "") -> dict[str, Any]:
    """A PostList as Mattermost sends it: `order` runs newest first."""
    newest_first = sorted(posts, key=lambda p: -p["create_at"])
    return {
        "order": [p["id"] for p in newest_first],
        "posts": {p["id"]: p for p in posts},
        "prev_post_id": prev,
        "next_post_id": next_,
    }


def _membership(channel_id: str) -> MMChannelMembership:
    return MMChannelMembership(
        channel_id=channel_id,
        msg_count=0,
        msg_count_root=0,
        mention_count=0,
        mention_count_root=0,
        last_viewed_at_ms=5_000,
        muted=False,
    )


def _http_error(status: int) -> httpx.HTTPStatusError:
    return httpx.HTTPStatusError(
        f"HTTP {status}",
        request=httpx.Request("GET", "https://mm.example"),
        response=httpx.Response(status),
    )


class FakeMM:
    """Records every Mattermost call the router makes, and answers it."""

    def __init__(self, monkeypatch) -> None:
        from waggle.integrations import mattermost as mm

        self.calls: list[tuple[str, tuple[Any, ...], dict[str, Any]]] = []
        self.crt_config = "always_on"
        self.token_ok = True
        self.page = _page([_post(P1, 1_000), _post(P2, 2_000), _post(P3, 3_000)], prev=_id("p0"))
        # What a `before` or an `after` fetch answers, when it differs from `page`.
        self.before_page: dict[str, Any] | None = None
        self.after_page: dict[str, Any] | None = None
        self.single_posts: dict[str, dict[str, Any]] = {}
        self.post_error: Exception | None = None
        self.posts_error: Exception | None = None
        self.channels_error: Exception | None = None
        self.teams_error: Exception | None = None
        self.members_error: Exception | None = None
        self.posts_args: dict[str, Any] = {}
        self.channels = [
            MMChannelBrief(
                id=C_OPEN, type="O", display_name="ontwikkeling", name="ontwikkeling", team_id=TEAM
            ),
            MMChannelBrief(id=C_DM, type="D", display_name="", name=f"{OTHER}__{ME}", team_id=""),
            MMChannelBrief(id=C_GROUP, type="G", display_name="", name="a1b2c3", team_id=""),
            MMChannelBrief(
                id=C_TEAMLESS, type="P", display_name="verweesd", name="verweesd", team_id=TEAM_GONE
            ),
            MMChannelBrief(id=C_ODD, type="X", display_name="vreemd", name="vreemd", team_id=TEAM),
        ]
        # Listed on request only.
        self.archived_channels: list[MMChannelBrief] = []
        # C_ARCHIVED is a membership without a channel row, until a test adds one.
        self.member_of = [C_OPEN, C_DM, C_GROUP, C_ARCHIVED, C_TEAMLESS, C_ODD]
        # What the lookup by id answers, for a channel the listing leaves out.
        self.by_id: dict[str, MMChannel] = {}
        fake = self

        def record(name: str):
            def wrap(fn):
                async def inner(_self, *args, **kwargs):
                    fake.calls.append((name, args, kwargs))
                    return await fn(*args, **kwargs)

                return inner

            return wrap

        @record("verify_token")
        async def verify_token():
            if not fake.token_ok:
                raise MattermostTokenInvalidError("unauthorized")
            return MMUser(id=ME, username="me", display_name="Me")

        @record("get_collapsed_threads_setting")
        async def get_collapsed_threads_setting():
            return fake.crt_config

        @record("list_my_channel_memberships")
        async def list_my_channel_memberships():
            return [_membership(cid) for cid in fake.member_of]

        @record("list_my_channels")
        async def list_my_channels(include_deleted=False):
            if fake.channels_error is not None:
                raise fake.channels_error
            return [*fake.channels, *(fake.archived_channels if include_deleted else [])]

        @record("list_my_teams")
        async def list_my_teams(ttl=300.0):
            if fake.teams_error is not None:
                raise fake.teams_error
            return [MMTeam(id=TEAM, name="digitaal", display_name="Digitale Overheid")]

        @record("get_channel")
        async def get_channel(channel_id, ttl=3600.0):
            if channel_id == C_ARCHIVED:
                raise httpx.HTTPStatusError(
                    "forbidden",
                    request=httpx.Request("GET", "https://mm.example"),
                    response=httpx.Response(403),
                )
            return fake.by_id.get(channel_id) or MMChannel(
                id=channel_id, name="x", display_name="x", team_id="", type="O"
            )

        @record("get_team_display_name")
        async def get_team_display_name(team_id, ttl=3600.0):
            raise httpx.HTTPStatusError(
                "not found",
                request=httpx.Request("GET", "https://mm.example"),
                response=httpx.Response(404),
            )

        @record("get_channel_posts")
        async def get_channel_posts(
            channel_id, *, before=None, after=None, per_page=5, collapsed_threads=True
        ):
            fake.posts_args = {
                "before": before,
                "after": after,
                "per_page": per_page,
                "collapsed_threads": collapsed_threads,
            }
            if fake.posts_error is not None:
                raise fake.posts_error
            if before and fake.before_page is not None:
                return fake.before_page
            if after and fake.after_page is not None:
                return fake.after_page
            return fake.page

        @record("get_post")
        async def get_post(post_id):
            if fake.post_error is not None:
                raise fake.post_error
            return fake.single_posts.get(post_id, {})

        @record("get_users_by_ids")
        async def get_users_by_ids(user_ids):
            return {
                uid: {"id": uid, "username": uid[:6], "first_name": "Naam", "last_name": uid[:4]}
                for uid in user_ids
            }

        @record("list_channel_members")
        async def list_channel_members(channel_id, limit=60):
            if fake.members_error is not None:
                raise fake.members_error
            return [
                MMUserAutocomplete(id=ME, username="me", display_name="Me"),
                MMUserAutocomplete(id=GROUPMATE, username="mate", display_name="Mate Jansen"),
            ]

        async def cursor_writer(*args, **kwargs):
            return None

        for name, fn in [
            ("verify_token", verify_token),
            ("get_collapsed_threads_setting", get_collapsed_threads_setting),
            ("list_my_channel_memberships", list_my_channel_memberships),
            ("list_my_channels", list_my_channels),
            ("list_my_teams", list_my_teams),
            ("get_channel", get_channel),
            ("get_team_display_name", get_team_display_name),
            ("get_channel_posts", get_channel_posts),
            ("get_post", get_post),
            ("get_users_by_ids", get_users_by_ids),
            ("list_channel_members", list_channel_members),
            *((name, record(name)(cursor_writer)) for name in CURSOR_WRITERS),
        ]:
            monkeypatch.setattr(mm.MattermostClient, name, fn)

    def names(self) -> list[str]:
        return [name for name, _, _ in self.calls]

    def named(self, channel_id: str) -> list[str]:
        """The calls that carried `channel_id`, flat or inside a list argument."""
        return [
            name
            for name, args, kwargs in self.calls
            if any(
                a == channel_id or (isinstance(a, list) and channel_id in a)
                for a in (*args, *kwargs.values())
            )
        ]


@pytest.fixture
def mm(monkeypatch) -> FakeMM:
    return FakeMM(monkeypatch)


def _url(channel_id: str, account_id, **params: Any) -> str:
    query = "&".join(f"{k}={v}" for k, v in {"account_id": account_id, **params}.items())
    return f"/api/mm/channels/{channel_id}/posts?{query}"


async def test_the_newest_page_comes_oldest_first_with_its_channel(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.get(_url(C_OPEN, acct.id))

    assert r.status_code == 200, r.text
    body = r.json()
    assert [m["post_id"] for m in body["messages"]] == [P1, P2, P3]
    assert body["channel"] == {
        "channel_id": C_OPEN,
        "channel_type": "O",
        "display_name": "ontwikkeling",
        "participant_ids": [],
        "team_id": TEAM,
        "team_display_name": "Digitale Overheid",
        "team_name": "digitaal",
        "archived": False,
    }
    assert body["has_earlier"] is True
    assert body["has_later"] is False
    assert body["anchor_post_id"] is None
    assert body["collapsed_threads"] is True
    assert body["current_user"]["user_id"] == ME
    assert mm.posts_args == {
        "before": None,
        "after": None,
        "per_page": 30,
        "collapsed_threads": True,
    }


async def test_before_id_pages_back_until_mattermost_has_nothing_earlier(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    mm.page = _page([_post(P1, 1_000)])

    r = await logged_in_client.get(_url(C_OPEN, acct.id, before_id=P2, limit=50))

    assert r.status_code == 200, r.text
    assert [m["post_id"] for m in r.json()["messages"]] == [P1]
    assert r.json()["has_earlier"] is False
    assert r.json()["has_later"] is True
    assert r.json()["anchor_post_id"] is None
    assert mm.posts_args["before"] == P2
    assert mm.posts_args["per_page"] == 50


@pytest.mark.parametrize(("next_id", "has_later"), [(P4, True), ("", False)])
async def test_after_id_pages_forward_until_mattermost_has_nothing_later(
    logged_in_client, session, user_id, mm, next_id, has_later
):
    acct = await _seed_account(session, user_id)
    mm.after_page = _page([_post(P2, 2_000), _post(P3, 3_000)], prev=P1, next_=next_id)

    r = await logged_in_client.get(_url(C_OPEN, acct.id, after_id=P1, limit=2))

    assert r.status_code == 200, r.text
    body = r.json()
    assert [m["post_id"] for m in body["messages"]] == [P2, P3]
    assert body["has_earlier"] is True
    assert body["has_later"] is has_later
    assert body["anchor_post_id"] is None
    assert mm.posts_args == {
        "before": None,
        "after": P1,
        "per_page": 2,
        "collapsed_threads": True,
    }


def _window_fetches(mm: FakeMM) -> list[tuple[str, dict[str, Any]]]:
    return [(args[0], kwargs) for name, args, kwargs in mm.calls if name == "get_channel_posts"]


@pytest.mark.parametrize(
    ("prev_id", "next_id"), [(_id("p0"), _id("p6")), (_id("p0"), ""), ("", _id("p6")), ("", "")]
)
async def test_around_id_opens_the_channel_at_a_message(
    logged_in_client, session, user_id, mm, prev_id, next_id
):
    acct = await _seed_account(session, user_id)
    anchor = _post(P3, 3_000, message='Het "café" is dicht', reply_count=2)
    mm.single_posts = {P3: anchor}
    # Mattermost names the cursor it was given as the inner cursor of a page.
    mm.before_page = _page([_post(P1, 1_000), _post(P2, 2_000)], prev=prev_id, next_=P3)
    followed = {**anchor, "last_reply_at": 9_000, "is_following": True}
    mm.after_page = _page([followed, _post(P4, 4_000), _post(P5, 5_000)], prev=P2, next_=next_id)

    r = await logged_in_client.get(_url(C_OPEN, acct.id, around_id=P3, limit=2))

    assert r.status_code == 200, r.text
    body = r.json()
    assert [m["post_id"] for m in body["messages"]] == [P1, P2, P3, P4, P5]
    assert body["messages"][2]["message"] == 'Het "café" is dicht'
    assert body["messages"][2]["author_display_name"] == f"Naam {OTHER[:4]}"
    assert body["anchor_post_id"] == P3
    assert body["has_earlier"] is bool(prev_id)
    assert body["has_later"] is bool(next_id)
    assert body["channel"]["display_name"] == "ontwikkeling"
    # The later page starts at the newest earlier message: only a channel page
    # says whether the anchor's thread is followed.
    assert body["messages"][2]["is_following"] is True
    assert body["messages"][2]["last_reply_at"] == "1970-01-01T00:00:09+00:00"
    assert _window_fetches(mm) == [
        (C_OPEN, {"before": P3, "per_page": 2, "collapsed_threads": True}),
        (C_OPEN, {"after": P2, "per_page": 3, "collapsed_threads": True}),
    ]
    assert mm.names().count("get_post") == 1


async def test_around_a_message_the_later_page_leaves_out(logged_in_client, session, user_id, mm):
    """Mattermost pages on the millisecond, so an anchor written in the same one
    as the message before it is not on the page after that message."""
    acct = await _seed_account(session, user_id)
    mm.single_posts = {P3: _post(P3, 2_000)}
    mm.before_page = _page([_post(P1, 1_000), _post(P2, 2_000)])
    mm.after_page = _page([_post(P4, 4_000)])

    r = await logged_in_client.get(_url(C_OPEN, acct.id, around_id=P3))

    assert r.status_code == 200, r.text
    assert sorted(m["post_id"] for m in r.json()["messages"]) == sorted([P1, P2, P3, P4])
    assert r.json()["anchor_post_id"] == P3


async def test_around_the_only_message_of_a_channel(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)
    mm.single_posts = {P1: _post(P1, 1_000)}
    mm.before_page = _page([], next_=P1)
    mm.after_page = _page([], prev=P1)

    r = await logged_in_client.get(_url(C_OPEN, acct.id, around_id=P1))

    assert r.status_code == 200, r.text
    assert [m["post_id"] for m in r.json()["messages"]] == [P1]
    assert r.json()["has_earlier"] is False
    assert r.json()["has_later"] is False
    assert [(k.get("before"), k.get("after"), k["per_page"]) for _, k in _window_fetches(mm)] == [
        (P1, None, 30),
        (None, P1, 30),
    ]


async def test_around_a_reply_opens_at_its_root_with_collapsed_threads(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    mm.single_posts = {P2: _post(P2, 2_000), P5: _post(P5, 5_000, root_id=P2)}
    mm.before_page = _page([_post(P1, 1_000)])
    mm.after_page = _page([_post(P3, 3_000)])

    r = await logged_in_client.get(_url(C_OPEN, acct.id, around_id=P5))

    assert r.status_code == 200, r.text
    assert [m["post_id"] for m in r.json()["messages"]] == [P1, P2, P3]
    assert r.json()["anchor_post_id"] == P2
    assert [args for name, args, _ in mm.calls if name == "get_post"] == [(P5,), (P2,)]
    assert [(k.get("before"), k.get("after")) for _, k in _window_fetches(mm)] == [
        (P2, None),
        (None, P1),
    ]


async def test_around_a_reply_opens_at_the_reply_without_collapsed_threads(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    mm.crt_config = "disabled"
    mm.single_posts = {P2: _post(P2, 2_000), P4: _post(P4, 4_000, root_id=P2)}
    mm.before_page = _page([_post(P2, 2_000), _post(P3, 3_000)])
    mm.after_page = _page([_post(P5, 5_000)])

    r = await logged_in_client.get(_url(C_OPEN, acct.id, around_id=P4))

    assert r.status_code == 200, r.text
    assert [m["post_id"] for m in r.json()["messages"]] == [P2, P3, P4, P5]
    assert r.json()["messages"][2]["root_id"] == P2
    assert r.json()["anchor_post_id"] == P4
    assert mm.names().count("get_post") == 1
    assert [k["collapsed_threads"] for _, k in _window_fetches(mm)] == [False, False]


@pytest.mark.parametrize(
    "single_posts",
    [
        {},
        {P5: _post(P5, 5_000, channel_id=C_FOREIGN)},
        {P5: _post(P5, 5_000, delete_at=6_000)},
        {P5: _post(P5, 5_000, root_id=P2)},
        {P5: _post(P5, 5_000, root_id=P2), P2: _post(P2, 2_000, delete_at=6_000)},
    ],
    ids=["gone", "other-channel", "deleted", "root-gone", "root-deleted"],
)
async def test_around_a_message_that_is_not_in_the_channel_is_404(
    logged_in_client, session, user_id, mm, single_posts
):
    acct = await _seed_account(session, user_id)
    mm.single_posts = single_posts

    r = await logged_in_client.get(_url(C_OPEN, acct.id, around_id=P5))

    assert r.status_code == 404
    assert r.json()["detail"] == "message not found"
    assert _window_fetches(mm) == []


@pytest.mark.parametrize(("upstream", "status"), [(403, 404), (500, 502)])
async def test_around_a_message_mattermost_refuses(
    logged_in_client, session, user_id, mm, upstream, status
):
    """A 403 reads as "not found": it would confirm that the message exists."""
    acct = await _seed_account(session, user_id)
    mm.post_error = _http_error(upstream)

    r = await logged_in_client.get(_url(C_OPEN, acct.id, around_id=P5))

    assert r.status_code == status
    assert (r.json()["detail"] == "message not found") is (status == 404)


async def test_around_id_in_a_channel_you_are_not_in_never_asks_for_the_message(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    mm.single_posts = {P5: _post(P5, 5_000, channel_id=C_FOREIGN)}

    r = await logged_in_client.get(_url(C_FOREIGN, acct.id, around_id=P5))

    assert r.status_code == 404
    assert r.json()["detail"] == "channel not found"
    assert sorted(mm.names()) == [
        "get_collapsed_threads_setting",
        "list_my_channel_memberships",
        "verify_token",
    ]


@pytest.mark.parametrize(
    "params",
    [
        {"before_id": P1, "after_id": P2},
        {"before_id": P1, "around_id": P2},
        {"after_id": P1, "around_id": P2},
        {"before_id": P1, "after_id": P2, "around_id": P3},
    ],
)
async def test_more_than_one_direction_is_400_and_reaches_no_server(
    logged_in_client, session, user_id, mm, params
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.get(_url(C_OPEN, acct.id, **params))

    assert r.status_code == 400
    assert r.json()["detail"] == "pass one of before_id, after_id or around_id"
    assert mm.calls == []


async def test_an_empty_channel_is_an_empty_page(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)
    mm.page = {"order": [], "posts": {}}

    r = await logged_in_client.get(_url(C_OPEN, acct.id))

    assert r.status_code == 200, r.text
    assert r.json()["messages"] == []
    assert r.json()["has_earlier"] is False


async def test_without_collapsed_threads_replies_come_inline(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    mm.crt_config = "disabled"
    mm.page = _page([_post(P1, 1_000), _post(P2, 2_000, root_id=P1)])

    r = await logged_in_client.get(_url(C_OPEN, acct.id))

    body = r.json()
    assert body["collapsed_threads"] is False
    assert mm.posts_args["collapsed_threads"] is False
    assert [m["root_id"] for m in body["messages"]] == ["", P1]


async def test_a_root_carries_what_its_thread_footer_needs(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)
    mm.page = _page([_post(P1, 1_000, reply_count=4, last_reply_at=9_000, is_following=True)])

    r = await logged_in_client.get(_url(C_OPEN, acct.id))

    (root,) = r.json()["messages"]
    assert root["reply_count"] == 4
    assert root["last_reply_at"] == "1970-01-01T00:00:09+00:00"
    assert root["is_following"] is True


async def test_a_direct_message_is_named_after_the_other_person(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.get(_url(C_DM, acct.id))

    channel = r.json()["channel"]
    assert channel["channel_type"] == "D"
    assert channel["display_name"] == f"Naam {OTHER[:4]}"
    assert channel["participant_ids"] == [OTHER]
    assert channel["team_id"] is None
    assert channel["team_display_name"] is None
    assert channel["team_name"] is None


async def test_a_group_conversation_is_named_after_the_others_in_it(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.get(_url(C_GROUP, acct.id))

    channel = r.json()["channel"]
    assert channel["channel_type"] == "G"
    assert channel["display_name"] == "Mate Jansen"
    assert channel["participant_ids"] == [GROUPMATE]


async def test_a_channel_mattermost_will_not_describe_still_shows_its_messages(
    logged_in_client, session, user_id, mm
):
    """A membership can lack a channel row, and an older server refuses the
    lookup by id as well."""
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.get(_url(C_ARCHIVED, acct.id))

    assert r.status_code == 200, r.text
    assert [m["post_id"] for m in r.json()["messages"]] == [P1, P2, P3]
    assert r.json()["channel"] == {
        "channel_id": C_ARCHIVED,
        "channel_type": "O",
        "display_name": "",
        "participant_ids": [],
        "team_id": None,
        "team_display_name": None,
        "team_name": None,
        "archived": False,
    }


async def test_an_archived_channel_mattermost_describes_says_it_is_archived(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    mm.member_of.append(C_FOREIGN)
    mm.by_id[C_FOREIGN] = MMChannel(
        id=C_FOREIGN,
        name="oud-project",
        display_name="Oud project",
        team_id=TEAM,
        type="O",
        archived=True,
    )

    r = await logged_in_client.get(_url(C_FOREIGN, acct.id))

    assert r.status_code == 200, r.text
    channel = r.json()["channel"]
    assert channel["display_name"] == "Oud project"
    assert channel["team_display_name"] == "Digitale Overheid"
    assert channel["archived"] is True


async def test_an_archived_channel_mattermost_only_lists_is_still_named(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    mm.archived_channels = [
        MMChannelBrief(
            id=C_ARCHIVED,
            type="O",
            display_name="Oud project",
            name="oud-project",
            team_id=TEAM,
            delete_at=1_798_014_665_122,
        )
    ]

    r = await logged_in_client.get(_url(C_ARCHIVED, acct.id))

    assert r.status_code == 200, r.text
    channel = r.json()["channel"]
    assert channel["display_name"] == "Oud project"
    assert channel["team_display_name"] == "Digitale Overheid"
    assert channel["archived"] is True


async def test_a_team_mattermost_will_not_describe_leaves_the_team_blank(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.get(_url(C_TEAMLESS, acct.id))

    assert r.status_code == 200, r.text
    channel = r.json()["channel"]
    assert channel["display_name"] == "verweesd"
    assert channel["team_id"] == TEAM_GONE
    assert channel["team_display_name"] is None
    assert channel["team_name"] is None


async def test_a_channel_type_we_do_not_know_reads_as_a_channel(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.get(_url(C_ODD, acct.id))

    assert r.status_code == 200, r.text
    assert r.json()["channel"]["channel_type"] == "O"


async def test_opening_a_channel_moves_no_read_cursor(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)

    for channel_id in (C_OPEN, C_DM, C_GROUP):
        r = await logged_in_client.get(_url(channel_id, acct.id))
        assert r.status_code == 200, r.text
    mm.single_posts = {P1: _post(P1, 1_000)}
    for param in ("before_id", "after_id", "around_id"):
        r = await logged_in_client.get(_url(C_OPEN, acct.id, **{param: P1}))
        assert r.status_code == 200, r.text

    assert not set(mm.names()) & set(CURSOR_WRITERS)


async def test_a_channel_you_are_not_in_is_404_before_anything_names_it(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.get(_url(C_FOREIGN, acct.id))

    assert r.status_code == 404
    assert r.json()["detail"] == "channel not found"
    assert mm.named(C_FOREIGN) == []
    assert sorted(mm.names()) == [
        "get_collapsed_threads_setting",
        "list_my_channel_memberships",
        "verify_token",
    ]


@pytest.mark.parametrize(
    "pair",
    [
        ("list_my_channel_memberships", "get_collapsed_threads_setting"),
        ("get_channel_posts", "list_my_channels"),
    ],
)
async def test_lookups_that_do_not_need_each_other_run_side_by_side(
    logged_in_client, session, user_id, mm, monkeypatch, pair
):
    """Each of the pair answers only once the other has been asked too."""
    acct = await _seed_account(session, user_id)
    both_asked = asyncio.Barrier(2)

    def meeting(answer):
        async def inner(*args, **kwargs):
            async with asyncio.timeout(2):
                await both_asked.wait()
            return await answer(*args, **kwargs)

        return inner

    for name in pair:
        monkeypatch.setattr(MattermostClient, name, meeting(getattr(MattermostClient, name)))

    r = await logged_in_client.get(_url(C_OPEN, acct.id))

    assert r.status_code == 200, r.text
    assert r.json()["channel"]["display_name"] == "ontwikkeling"


async def test_someone_elses_account_is_404_without_a_mattermost_call(
    logged_in_client, session, user_id, mm
):
    other = User(oidc_sub="kc-someone-else", email="else@example.com")
    session.add(other)
    await session.flush()
    acct = await _seed_account(session, user_id, owner_id=other.id)

    r = await logged_in_client.get(_url(C_OPEN, acct.id))

    assert r.status_code == 404
    assert mm.calls == []


@pytest.mark.parametrize(
    "url",
    [
        "/api/mm/channels/NOT-AN-ID/posts?account_id={acct}",
        f"/api/mm/channels/{C_OPEN}/posts?account_id={{acct}}&before_id=../../users",
        f"/api/mm/channels/{C_OPEN}/posts?account_id={{acct}}&after_id=%C3%A9%C3%A9n",
        f"/api/mm/channels/{C_OPEN}/posts?account_id={{acct}}&around_id=",
        f"/api/mm/channels/{C_OPEN}/posts?account_id={{acct}}&around_id=%22{P1}%22",
        f"/api/mm/channels/{C_OPEN}/posts?account_id={{acct}}&limit=0",
        f"/api/mm/channels/{C_OPEN}/posts?account_id={{acct}}&limit=201",
        f"/api/mm/channels/{C_OPEN}/posts?account_id=geen-uuid",
        f"/api/mm/channels/{C_OPEN}/posts",
    ],
)
async def test_a_malformed_request_is_422_and_reaches_no_server(
    logged_in_client, session, user_id, mm, url
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.get(url.format(acct=acct.id))

    assert r.status_code == 422
    assert mm.calls == []


async def test_a_dead_token_asks_to_reconnect(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)
    mm.token_ok = False

    r = await logged_in_client.get(_url(C_OPEN, acct.id))

    assert r.status_code == 401
    assert r.json()["detail"] == RECONNECT_REQUIRED_DETAIL


async def test_a_token_that_dies_at_the_posts_asks_to_reconnect(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    mm.posts_error = MattermostTokenInvalidError("unauthorized")

    r = await logged_in_client.get(_url(C_OPEN, acct.id))

    assert r.status_code == 401
    assert r.json()["detail"] == RECONNECT_REQUIRED_DETAIL


@pytest.mark.parametrize(
    ("channel_id", "lookup", "error"),
    [
        (C_OPEN, "channels_error", MattermostError("list channels failed", status_code=404)),
        (C_OPEN, "channels_error", RuntimeError("kapot")),
        (C_OPEN, "teams_error", MattermostError("list teams failed", status_code=503)),
        (C_GROUP, "members_error", _http_error(500)),
    ],
)
async def test_a_failing_channel_lookup_leaves_the_header_blank_and_keeps_the_messages(
    logged_in_client, session, user_id, mm, monkeypatch, channel_id, lookup, error
):
    acct = await _seed_account(session, user_id)
    setattr(mm, lookup, error)
    cap = CapturingLogger()
    monkeypatch.setattr(mm_channels, "log", cap)

    r = await logged_in_client.get(_url(channel_id, acct.id))

    # The kind of failure only: no channel, no message, no upstream text.
    assert [(c.method_name, c.args, c.kwargs) for c in cap.calls] == [
        ("warning", ("mm_channel_header_failed",), {"error": type(error).__name__})
    ]

    assert r.status_code == 200, r.text
    assert [m["post_id"] for m in r.json()["messages"]] == [P1, P2, P3]
    assert r.json()["channel"] == {
        "channel_id": channel_id,
        "channel_type": "O",
        "display_name": "",
        "participant_ids": [],
        "team_id": None,
        "team_display_name": None,
        "team_name": None,
        "archived": False,
    }


async def test_a_token_that_dies_at_the_channel_lookup_asks_to_reconnect(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    mm.channels_error = MattermostTokenInvalidError("unauthorized")

    r = await logged_in_client.get(_url(C_OPEN, acct.id))

    assert r.status_code == 401
    assert r.json()["detail"] == RECONNECT_REQUIRED_DETAIL


@pytest.mark.parametrize("status", [403, 404])
async def test_a_channel_mattermost_refuses_to_read_is_404(
    logged_in_client, session, user_id, mm, status
):
    """Removed from the channel between the membership read and the posts."""
    acct = await _seed_account(session, user_id)
    mm.posts_error = _http_error(status)

    r = await logged_in_client.get(_url(C_OPEN, acct.id))

    assert r.status_code == 404
    assert r.json()["detail"] == "channel not found"


async def test_a_server_error_on_the_posts_stays_502(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)
    mm.posts_error = _http_error(500)

    r = await logged_in_client.get(_url(C_OPEN, acct.id))

    assert r.status_code == 502


async def test_a_malformed_post_is_502(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)
    mm.page = _page([_post(P1, 1_000, user_id=["geen", "id"])])

    r = await logged_in_client.get(_url(C_OPEN, acct.id))

    assert r.status_code == 502


async def test_a_mattermost_failure_is_502_without_its_body(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)
    mm.posts_error = RuntimeError("https://mm.example/api/v4 token=geheim")

    r = await logged_in_client.get(_url(C_OPEN, acct.id))

    assert r.status_code == 502
    assert "geheim" not in r.text
    assert "mm.example" not in r.text


async def test_it_needs_a_session(client, session, user_id, mm):
    acct = await _seed_account(session, user_id)

    r = await client.get(_url(C_OPEN, acct.id))

    assert r.status_code == 401
    assert mm.calls == []


async def test_the_dev_mock_serves_a_channel_you_can_page_back_through(
    logged_in_client, session, user_id, dev_mm_mock
):
    """The preview runs on the dev mock, so the page has to work against it."""
    from devtools.mattermost_dev import TIMELINE_CHANNEL_ID, reset_dev_mock_state

    reset_dev_mock_state()
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.get(_url(TIMELINE_CHANNEL_ID, acct.id))

    assert r.status_code == 200, r.text
    first = r.json()
    assert first["channel"]["display_name"] == "Town Square"
    assert first["channel"]["team_display_name"] == "Digitale Overheid"
    assert len(first["messages"]) == 30
    assert first["has_earlier"] is True

    seen = [m["post_id"] for m in first["messages"]]
    page = first
    for _ in range(20):
        if not page["has_earlier"]:
            break
        r = await logged_in_client.get(
            _url(TIMELINE_CHANNEL_ID, acct.id, before_id=page["messages"][0]["post_id"], limit=50)
        )
        assert r.status_code == 200, r.text
        page = r.json()
        older = [m["post_id"] for m in page["messages"]]
        assert older
        assert not set(older) & set(seen)
        assert page["messages"][-1]["posted_at"] < first["messages"][0]["posted_at"]
        seen = [*older, *seen]

    assert page["has_earlier"] is False
    assert len(seen) == len(set(seen))


async def test_the_dev_mock_opens_a_channel_at_an_answer_to_a_seeded_card(
    logged_in_client, session, user_id, dev_mm_mock
):
    """What a search hit on a sent answer does in the preview."""
    from devtools.dev_seed import _mm_source_data
    from devtools.mattermost_dev import (
        TIMELINE_CHANNEL_ID,
        DevMockMattermostClient,
        dev_channels,
        reset_dev_mock_state,
    )

    reset_dev_mock_state()
    acct = await _seed_account(session, user_id)
    channel = next(c for c in dev_channels() if c.type == "O" and c.id != TIMELINE_CHANNEL_ID)
    root_id = _mm_source_data(88, channel.name, channel.id)["post_id"]
    answer = await DevMockMattermostClient().create_post(
        channel_id=channel.id, message="Mijn antwoord.", root_id=root_id
    )

    r = await logged_in_client.get(_url(channel.id, acct.id, around_id=answer.id))

    assert r.status_code == 200, r.text
    assert r.json()["anchor_post_id"] == root_id
    around = {m["post_id"]: m for m in r.json()["messages"]}
    assert root_id in around

    # The page moves on to the channel's newest messages from there, and those
    # are the same conversation.
    r = await logged_in_client.get(_url(channel.id, acct.id, limit=200))
    assert r.status_code == 200, r.text
    newest = {m["post_id"]: m for m in r.json()["messages"]}
    assert around.keys() <= newest.keys()
    assert newest[root_id] == around[root_id]

    r = await logged_in_client.get(
        f"/api/mm/unread/threads/{root_id}/posts",
        params={"account_id": str(acct.id), "channel_id": channel.id},
    )

    assert r.status_code == 200, r.text
    thread = {m["post_id"]: m["message"] for m in r.json()["messages"]}
    assert thread[answer.id] == "Mijn antwoord."
    assert newest[root_id]["reply_count"] == len(thread) - 1


# --- /api/mm/sidebar --------------------------------------------------------


def _sidebar_calls(monkeypatch, mm: FakeMM, *, error: Exception | None = None) -> None:
    """Teach the fake the two calls only the arrangement makes."""
    from waggle.integrations import mattermost

    async def list_sidebar_categories(_self, user_id, team_id):
        mm.calls.append(("list_sidebar_categories", (user_id, team_id), {}))
        if error is not None:
            raise error

        def category(cid: str, kind: str, sorting: str, **extra: Any) -> MMSidebarCategory:
            return MMSidebarCategory(
                id=cid,
                type=kind,
                display_name=cid,
                muted=False,
                channel_ids=(C_OPEN,),
                team_id=team_id,
                sorting=sorting,
                **extra,
            )

        return [
            category("Ideeën", "custom", "manual", collapsed=True),
            category("fav", "favorites", "recent"),
            category("dms", "direct_messages", "recent"),
            category("chan", "channels", ""),
            category("beheerd", "managed", "nieuw"),
        ]

    async def get_team_order(_self, user_id):
        mm.calls.append(("get_team_order", (user_id,), {}))
        return [TEAM_GONE, TEAM]

    monkeypatch.setattr(
        mattermost.MattermostClient, "list_sidebar_categories", list_sidebar_categories
    )
    monkeypatch.setattr(mattermost.MattermostClient, "get_team_order", get_team_order)


async def test_the_sidebar_answers_the_users_own_arrangement(
    logged_in_client, session, user_id, mm, monkeypatch
):
    _sidebar_calls(monkeypatch, mm)
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.get(f"/api/mm/sidebar?account_id={acct.id}")

    assert r.status_code == 200, r.text

    def category(cid: str, kind: str, sorting: str, collapsed: bool = False) -> dict[str, Any]:
        return {
            "id": cid,
            "kind": kind,
            "display_name": cid,
            "sorting": sorting,
            "collapsed": collapsed,
            "channel_ids": [C_OPEN],
        }

    assert r.json() == {
        "team_order": [TEAM_GONE, TEAM],
        "teams": [
            {
                "team_id": TEAM,
                "categories": [
                    category("Ideeën", "custom", "manual", collapsed=True),
                    category("fav", "favorites", "recent"),
                    category("chan", "channels", "alpha"),
                    category("beheerd", "custom", "alpha"),
                ],
            }
        ],
    }
    assert not set(CURSOR_WRITERS) & set(mm.names())


async def test_the_sidebar_of_an_unknown_account_is_404(logged_in_client, mm):
    r = await logged_in_client.get(f"/api/mm/sidebar?account_id={uuid.uuid4()}")
    assert r.status_code == 404
    assert r.json()["detail"] != "Not Found"  # that is a route that does not exist
    assert mm.calls == []


async def test_the_sidebar_checks_the_owner_before_the_cache(
    logged_in_client, session, user_id, mm, monkeypatch
):
    """The cached entry sits under the caller's own key, so only the order of
    the two steps keeps an account that is not theirs from answering."""
    _sidebar_calls(monkeypatch, mm)
    other = User(oidc_sub="kc-someone-else", email="else@example.com")
    session.add(other)
    await session.flush()
    foreign = await _seed_account(session, user_id, owner_id=other.id)
    entry = mm_targets_service._entry(user_id, foreign.id)
    entry.my_id = ME
    entry.team_order = [TEAM]
    entry.postvak = mm_targets_service.PostvakContext(teams=[], categories=[])

    r = await logged_in_client.get(f"/api/mm/sidebar?account_id={foreign.id}")

    assert r.status_code == 404
    assert mm.calls == []


async def test_the_sidebar_with_a_dead_token_is_401(
    logged_in_client, session, user_id, mm, monkeypatch
):
    _sidebar_calls(monkeypatch, mm)
    mm.token_ok = False
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.get(f"/api/mm/sidebar?account_id={acct.id}")

    assert r.status_code == 401
    assert r.json()["detail"] == RECONNECT_REQUIRED_DETAIL


@pytest.mark.parametrize(
    "error",
    [
        MattermostError("geheim", status_code=500),
        # A team the caller has just left. A 404 here would read as an unknown account.
        MattermostError("geheim", status_code=404),
        httpx.ConnectError("geheim"),
    ],
)
async def test_the_sidebar_is_502_when_mattermost_fails(
    logged_in_client, session, user_id, mm, monkeypatch, error
):
    _sidebar_calls(monkeypatch, mm, error=error)
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.get(f"/api/mm/sidebar?account_id={acct.id}")

    assert r.status_code == 502
    assert "geheim" not in r.text


async def test_the_sidebar_needs_a_session(client, mm):
    r = await client.get(f"/api/mm/sidebar?account_id={uuid.uuid4()}")
    assert r.status_code == 401
    assert mm.calls == []


async def test_the_dev_mock_serves_an_arranged_sidebar(
    logged_in_client, session, user_id, dev_mm_mock
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.get(f"/api/mm/sidebar?account_id={acct.id}")

    assert r.status_code == 200, r.text
    body = r.json()
    assert body["team_order"] == [t["team_id"] for t in body["teams"]]
    assert [c["display_name"] for c in body["teams"][0]["categories"]] == [
        "Favorieten",
        "Kanalen",
        "Projecten",
    ]
