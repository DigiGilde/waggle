"""Integration tests for the Postvak router, /api/mm/unread.

The security cases are the point of this file: a channel_id in a request is
untrusted, and the process-level channel/team name cache is not keyed per
tenant, so a lookup for a channel the caller is not a member of is a leak even
when its answer is discarded. Every such test therefore asserts on the recorded
Mattermost calls, not only on the status code.
"""

from __future__ import annotations

import uuid
from dataclasses import replace
from typing import Any

import pytest

from waggle.config import get_settings
from waggle.crypto import encrypt_token
from waggle.integrations.mattermost import (
    MattermostError,
    MattermostTokenInvalidError,
    MMChannelBrief,
    MMChannelMembership,
    MMSidebarCategory,
    MMThreadSummary,
    MMUser,
    MMUserAutocomplete,
)
from waggle.mm_errors import PERMANENT_MM_DETAIL, RECONNECT_REQUIRED_DETAIL
from waggle.models import ConnectedAccount
from waggle.services import mm_targets_service


@pytest.fixture(autouse=True)
def _clear_target_cache(user_id):
    """The Postvak's teams, categories and group names share the composer's
    cache, which outlives a request by design and so also a test."""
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
C_OPEN = _id("copen")
C_DM = _id("cdm")
C_GROUP = _id("cgrp")
C_READ = _id("cread")
C_ARCHIVED = _id("carch")
C_NOMEMBER = _id("cnomem")
C_ORPHAN = _id("corphan")
C_DM_REVERSED = _id("cdmrev")
C_DM_ODD = _id("cdmodd")
C_FOREIGN = _id("cforeign")
P_NEW = _id("pnew")
P_OLD = _id("pold")
P_REPLY = _id("preply")
P_FOREIGN = _id("pforeign")
THREAD = _id("throot")

VIEWED_AT = 5_000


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


def _post(pid: str, create_at: int, *, channel_id: str = C_OPEN, root_id: str = "") -> dict:
    return {
        "id": pid,
        "channel_id": channel_id,
        "user_id": OTHER,
        "message": pid,
        "create_at": create_at,
        "root_id": root_id,
        "metadata": {},
    }


class FakeMM:
    """Records every Mattermost call the router makes, and answers it."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, tuple[Any, ...]]] = []
        self.channels = [
            MMChannelBrief(
                id=C_OPEN,
                type="O",
                display_name="ontwikkeling",
                name="ontwikkeling",
                team_id=TEAM,
                last_post_at=9_000,
                # Root and total deliberately differ, so the two CRT branches of
                # unread_count cannot both produce the same number.
                total_msg_count=15,
                total_msg_count_root=12,
            ),
            MMChannelBrief(
                id=C_DM,
                type="D",
                display_name="",
                name=f"{ME}__{OTHER}",
                team_id="",
                last_post_at=8_000,
                total_msg_count=4,
                total_msg_count_root=4,
            ),
            MMChannelBrief(
                id=C_DM_REVERSED,
                type="D",
                display_name="",
                # The other participant first: MM sorts the two ids, not us.
                name=f"{OTHER}__{ME}",
                team_id="",
                last_post_at=8_000,
                total_msg_count=4,
                total_msg_count_root=4,
            ),
            MMChannelBrief(
                id=C_DM_ODD,
                type="D",
                display_name="",
                name="not-a-dm-name",
                team_id="",
                last_post_at=8_000,
                total_msg_count=4,
                total_msg_count_root=4,
            ),
            MMChannelBrief(
                id=C_GROUP,
                type="G",
                display_name="",
                name=_id("hash"),
                team_id="",
                last_post_at=7_000,
                total_msg_count=3,
                total_msg_count_root=3,
            ),
            MMChannelBrief(
                id=C_READ,
                type="O",
                display_name="stil",
                name="stil",
                team_id=TEAM,
                last_post_at=1_000,
                total_msg_count=2,
                total_msg_count_root=2,
            ),
            MMChannelBrief(
                id=C_ARCHIVED,
                type="O",
                display_name="oud",
                name="oud",
                team_id=TEAM,
                last_post_at=6_000,
                delete_at=6_100,
                total_msg_count=9,
                total_msg_count_root=9,
            ),
            MMChannelBrief(
                id=C_NOMEMBER,
                type="O",
                display_name="niet-lid",
                name="niet-lid",
                team_id=TEAM,
                last_post_at=6_000,
                total_msg_count=9,
                total_msg_count_root=9,
            ),
        ]
        self.memberships = [
            MMChannelMembership(
                channel_id=C_OPEN,
                msg_count=10,
                msg_count_root=10,
                mention_count=3,
                mention_count_root=1,
                last_viewed_at_ms=VIEWED_AT,
                muted=False,
            ),
            MMChannelMembership(
                channel_id=C_DM,
                msg_count=3,
                msg_count_root=3,
                mention_count=0,
                mention_count_root=0,
                last_viewed_at_ms=VIEWED_AT,
                muted=False,
            ),
            MMChannelMembership(
                channel_id=C_DM_REVERSED,
                msg_count=3,
                msg_count_root=3,
                mention_count=0,
                mention_count_root=0,
                last_viewed_at_ms=VIEWED_AT,
                muted=False,
            ),
            MMChannelMembership(
                channel_id=C_DM_ODD,
                msg_count=3,
                msg_count_root=3,
                mention_count=0,
                mention_count_root=0,
                last_viewed_at_ms=VIEWED_AT,
                muted=False,
            ),
            MMChannelMembership(
                channel_id=C_GROUP,
                msg_count=1,
                msg_count_root=1,
                mention_count=0,
                mention_count_root=0,
                last_viewed_at_ms=VIEWED_AT,
                muted=False,
            ),
            MMChannelMembership(
                channel_id=C_READ,
                msg_count=2,
                msg_count_root=2,
                mention_count=0,
                mention_count_root=0,
                last_viewed_at_ms=VIEWED_AT,
                muted=False,
            ),
            MMChannelMembership(
                channel_id=C_ARCHIVED,
                msg_count=0,
                msg_count_root=0,
                mention_count=0,
                mention_count_root=0,
                last_viewed_at_ms=VIEWED_AT,
                muted=False,
            ),
            # A membership with no channel row: the counts are unknowable.
            MMChannelMembership(
                channel_id=C_ORPHAN,
                msg_count=0,
                msg_count_root=0,
                mention_count=0,
                mention_count_root=0,
                last_viewed_at_ms=VIEWED_AT,
                muted=False,
            ),
        ]
        self.categories = [
            MMSidebarCategory(
                id=_id("catfav"),
                type="favorites",
                display_name="Favorieten",
                muted=False,
                channel_ids=(C_OPEN,),
            ),
            MMSidebarCategory(
                id=_id("catch"),
                type="channels",
                display_name="Kanalen",
                muted=False,
                channel_ids=(C_READ,),
            ),
        ]
        self.threads = [
            MMThreadSummary(
                id=THREAD,
                reply_count=7,
                last_reply_at_ms=9_500,
                last_viewed_at_ms=VIEWED_AT,
                unread_replies=2,
                unread_mentions=1,
                is_urgent=True,
                channel_id=C_OPEN,
            ),
            MMThreadSummary(
                id=_id("thquiet"),
                reply_count=3,
                last_reply_at_ms=2_000,
                last_viewed_at_ms=VIEWED_AT,
                unread_replies=0,
                unread_mentions=0,
                is_urgent=False,
                channel_id=C_OPEN,
            ),
        ]
        self.team_ids = [TEAM]
        self.crt_config = "always_on"
        self.channels_error: Exception | None = None
        self.unread_page: dict[str, Any] | None = None
        self.unread_limits: tuple[int, int] | None = None
        self.unread_collapsed: bool | None = None
        self.channel_page: dict[str, Any] | None = None
        self.channel_page_args: dict[str, Any] | None = None
        self.thread_posts: list[dict[str, Any]] | None = None
        self.verify_error: Exception | None = None
        # Where a post lives, for the endpoints that check the claimed channel.
        self.post_channels: dict[str, str] = {}

    def called(self, name: str) -> bool:
        return any(c[0] == name for c in self.calls)

    def count(self, name: str) -> int:
        return sum(1 for c in self.calls if c[0] == name)

    def install(self, monkeypatch) -> None:
        from waggle.integrations import mattermost as mm

        fake = self

        def record(name):
            def wrapper(fn):
                async def inner(self, *args, **kwargs):
                    fake.calls.append((name, args))
                    return await fn(*args, **kwargs)

                return inner

            return wrapper

        @record("verify_token")
        async def verify_token():
            if fake.verify_error:
                raise fake.verify_error
            return MMUser(id=ME, username="me", display_name="Me")

        @record("get_collapsed_threads_setting")
        async def get_collapsed_threads_setting():
            return fake.crt_config

        @record("list_my_channel_memberships")
        async def list_my_channel_memberships():
            return fake.memberships

        @record("list_my_channels")
        async def list_my_channels():
            if fake.channels_error:
                raise fake.channels_error
            return fake.channels

        @record("list_my_teams")
        async def list_my_teams(ttl=300.0):
            from waggle.integrations.mattermost import MMTeam

            # Slug and display name differ, so a row carrying the slug fails.
            return [
                MMTeam(id=tid, name="rijk", display_name="Rijksoverheid") for tid in fake.team_ids
            ]

        @record("list_sidebar_categories")
        async def list_sidebar_categories(user_id, team_id):
            return fake.categories

        @record("list_unread_threads")
        async def list_unread_threads(user_id, team_id):
            # Like Mattermost: a team's list also carries every DM and group thread.
            team_of = {c.id: c.team_id for c in fake.channels}
            threads = [t for t in fake.threads if team_of.get(t.channel_id, TEAM) in (team_id, "")]
            return threads, len(threads)

        @record("get_users_by_ids")
        async def get_users_by_ids(user_ids):
            return {
                uid: {"id": uid, "username": uid[:6], "first_name": "Naam", "last_name": uid[:4]}
                for uid in user_ids
            }

        @record("list_channel_members")
        async def list_channel_members(channel_id, limit=60):
            return [
                MMUserAutocomplete(id=ME, username="me", display_name="Me"),
                MMUserAutocomplete(id=GROUPMATE, username="mate", display_name="Mate Jansen"),
            ]

        @record("get_unread_posts")
        async def get_unread_posts(
            user_id, channel_id, *, limit_before=30, limit_after=30, collapsed_threads=False
        ):
            fake.unread_limits = (limit_before, limit_after)
            fake.unread_collapsed = collapsed_threads
            if fake.unread_page is not None:
                return fake.unread_page
            posts = [_post(P_OLD, 4_000), _post(P_NEW, 9_000)]
            return {"order": [p["id"] for p in posts], "posts": {p["id"]: p for p in posts}}

        @record("get_channel_posts")
        async def get_channel_posts(
            channel_id, *, before=None, after=None, per_page=5, collapsed_threads=True
        ):
            fake.channel_page_args = {
                "before": before,
                "after": after,
                "per_page": per_page,
                "collapsed_threads": collapsed_threads,
            }
            if fake.channel_page is not None:
                return fake.channel_page
            return {"order": [], "posts": {}}

        @record("get_thread")
        async def get_thread(post_id):
            posts = fake.thread_posts
            if posts is None:
                posts = [
                    _post(THREAD, 3_000),
                    _post(P_NEW, 9_000, root_id=THREAD),
                ]
            return {"order": [p["id"] for p in posts], "posts": {p["id"]: p for p in posts}}

        @record("get_post")
        async def get_post(post_id):
            if post_id == P_FOREIGN:
                return _post(P_FOREIGN, 9_000, channel_id=C_FOREIGN)
            # A reply, so a write that names the thread root instead of the post
            # itself is a different id rather than the same one.
            if post_id == P_REPLY:
                return _post(P_REPLY, 9_000, root_id=THREAD)
            return _post(post_id, 9_000, channel_id=fake.post_channels.get(post_id, C_OPEN))

        @record("set_post_unread")
        async def set_post_unread(user_id, post_id):
            return None

        @record("mark_thread_read")
        async def mark_thread_read(user_id, team_id, thread_id, timestamp_ms):
            return None

        @record("mark_channel_read")
        async def mark_channel_read(user_id, channel_id):
            return None

        @record("set_thread_following")
        async def set_thread_following(user_id, team_id, thread_id, *, following):
            fake.calls.append(("set_thread_following:following", (following,)))

        @record("set_channel_auto_follow_threads")
        async def set_channel_auto_follow_threads(user_id, channel_id, *, enabled):
            fake.calls.append(("set_channel_auto_follow_threads:enabled", (enabled,)))

        for name, fn in [
            ("verify_token", verify_token),
            ("get_collapsed_threads_setting", get_collapsed_threads_setting),
            ("list_my_channel_memberships", list_my_channel_memberships),
            ("list_my_channels", list_my_channels),
            ("list_my_teams", list_my_teams),
            ("list_sidebar_categories", list_sidebar_categories),
            ("list_unread_threads", list_unread_threads),
            ("get_users_by_ids", get_users_by_ids),
            ("list_channel_members", list_channel_members),
            ("get_unread_posts", get_unread_posts),
            ("get_channel_posts", get_channel_posts),
            ("get_thread", get_thread),
            ("get_post", get_post),
            ("set_post_unread", set_post_unread),
            ("mark_thread_read", mark_thread_read),
            ("mark_channel_read", mark_channel_read),
            ("set_thread_following", set_thread_following),
            ("set_channel_auto_follow_threads", set_channel_auto_follow_threads),
        ]:
            monkeypatch.setattr(mm.MattermostClient, name, fn)


@pytest.fixture
def mm(monkeypatch) -> FakeMM:
    fake = FakeMM()
    fake.install(monkeypatch)
    return fake


# ---------------------------------------------------------------- listing ----


async def test_listing_returns_one_row_per_channel_carrying_its_threads(
    logged_in_client, session, user_id, mm
):
    """A thread is not a row of its own: the reader sees one channel, so its
    threads ride along on the channel's row and are counted into it."""
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.get(f"/api/mm/unread?account_id={acct.id}")

    assert r.status_code == 200, r.text
    body = r.json()
    rows = {row["channel_id"]: row for row in body["items"]}

    channel = rows[C_OPEN]
    # 2 unread in the channel plus the thread's 2 unread replies, and the same
    # sum for the mentions: one number for one row.
    assert channel["unread_count"] == 4
    assert channel["mention_count"] == 2
    assert channel["priority"] == "top"
    assert channel["priority_source"] == "sidebar"
    assert channel["display_name"] == "ontwikkeling"
    # Only the id travels: the thread's own counts are already in the row's.
    assert channel["threads"] == [{"id": THREAD}]
    # The newest activity in the row includes its threads', not only the
    # channel's own last post.
    assert channel["last_activity_at"] == 9_500

    # A read channel is not a row, and neither is an archived one or a channel
    # we hold no membership for. A thread with nothing unread is carried by
    # nobody.
    assert C_READ not in rows
    assert C_ARCHIVED not in rows
    assert C_NOMEMBER not in rows

    # Mentions first, then newest activity - and no second row for the thread.
    assert next(row["channel_id"] for row in body["items"]) == C_OPEN
    assert len(body["items"]) == len({row["channel_id"] for row in body["items"]})


async def test_listing_makes_a_row_of_a_channel_that_is_unread_only_in_a_thread(
    logged_in_client, session, user_id, mm
):
    """The channel itself is read, so without its thread it would not be a row
    at all - and the unread reply would have nowhere to appear."""
    acct = await _seed_account(session, user_id)
    mm.threads = [
        MMThreadSummary(
            id=THREAD,
            reply_count=2,
            last_reply_at_ms=9_500,
            last_viewed_at_ms=VIEWED_AT,
            unread_replies=1,
            unread_mentions=0,
            is_urgent=False,
            channel_id=C_READ,
        )
    ]

    r = await logged_in_client.get(f"/api/mm/unread?account_id={acct.id}")

    assert r.status_code == 200, r.text
    rows = {row["channel_id"]: row for row in r.json()["items"]}
    assert rows[C_READ]["unread_count"] == 1
    assert rows[C_READ]["display_name"] == "stil"
    assert [t["id"] for t in rows[C_READ]["threads"]] == [THREAD]


async def test_listing_counts_a_dm_thread_once_however_many_teams_list_it(
    logged_in_client, session, user_id, mm
):
    """Mattermost returns DM and group threads in the thread list of every team,
    so a user in three teams gets the same DM thread three times."""
    acct = await _seed_account(session, user_id)
    mm.team_ids = [TEAM, _id("team2"), _id("team3")]
    # The DM itself is read, so every count on its row comes from the thread.
    mm.memberships = [
        replace(m, msg_count=4, msg_count_root=4) if m.channel_id == C_DM else m
        for m in mm.memberships
    ]
    mm.threads = [
        MMThreadSummary(
            id=THREAD,
            reply_count=4,
            last_reply_at_ms=9_500,
            last_viewed_at_ms=VIEWED_AT,
            unread_replies=1,
            unread_mentions=1,
            is_urgent=False,
            channel_id=C_DM,
        )
    ]

    r = await logged_in_client.get(f"/api/mm/unread?account_id={acct.id}")

    assert r.status_code == 200, r.text
    rows = {row["channel_id"]: row for row in r.json()["items"]}
    assert mm.count("list_unread_threads") == 3
    assert rows[C_DM]["unread_count"] == 1
    assert rows[C_DM]["mention_count"] == 1
    assert rows[C_DM]["threads"] == [{"id": THREAD}]


async def test_listing_carries_the_channels_auto_follow_setting(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    mm.memberships = [
        replace(m, auto_follow_threads=True) if m.channel_id == C_OPEN else m
        for m in mm.memberships
    ]

    r = await logged_in_client.get(f"/api/mm/unread?account_id={acct.id}")

    assert r.status_code == 200, r.text
    rows = {row["channel_id"]: row for row in r.json()["items"]}
    assert rows[C_OPEN]["auto_follow_threads"] is True
    assert rows[C_DM]["auto_follow_threads"] is False


async def test_listing_names_the_team_by_display_name_not_by_slug(
    logged_in_client, session, user_id, mm
):
    """Every team has a Town Square, so the channel name alone identifies
    nothing. The name on the row is the human one; `MMTeam.name` is a URL slug."""
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.get(f"/api/mm/unread?account_id={acct.id}")

    assert r.status_code == 200, r.text
    rows = {row["channel_id"]: row for row in r.json()["items"]}
    assert rows[C_OPEN]["team_display_name"] == "Rijksoverheid"
    # A DM belongs to no team, so there is nothing to name.
    assert rows[C_DM]["team_display_name"] is None
    # The slug rides along separately: a permalink needs /{slug}/pl/{post_id},
    # and a DM has none - that link goes through /_redirect/pl/{post_id}.
    assert rows[C_OPEN]["team_name"] == "rijk"
    assert rows[C_DM]["team_name"] is None


async def test_listing_names_dm_and_group_from_participants(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.get(f"/api/mm/unread?account_id={acct.id}")

    assert r.status_code == 200, r.text
    rows = {row["channel_id"]: row for row in r.json()["items"]}
    assert rows[C_DM]["display_name"] == f"Naam {OTHER[:4]}"
    assert rows[C_DM_REVERSED]["display_name"] == f"Naam {OTHER[:4]}"
    # A name that is not `idA__idB` resolves to nobody; the row still reads.
    assert rows[C_DM_ODD]["display_name"] == "Direct bericht"
    assert rows[C_GROUP]["display_name"] == "Mate Jansen"
    # Neither falls back to the raw MM name.
    assert "__" not in rows[C_DM]["display_name"]
    assert rows[C_GROUP]["display_name"] != ""


async def test_listing_carries_the_participants_of_a_dm_and_a_group(
    logged_in_client, session, user_id, mm
):
    """The row's display_name is built server-side, so without the ids the page
    cannot draw the other person's avatar. Both come from lookups the listing
    already makes - users/ids for a DM, the member list for a group."""
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.get(f"/api/mm/unread?account_id={acct.id}")

    assert r.status_code == 200, r.text
    rows = {row["channel_id"]: row for row in r.json()["items"]}
    assert rows[C_DM]["participant_ids"] == [OTHER]
    assert rows[C_DM_REVERSED]["participant_ids"] == [OTHER]
    # A name that is not `idA__idB` resolves to nobody, and says so.
    assert rows[C_DM_ODD]["participant_ids"] == []
    # The group's own members, minus the caller: an avatar per person.
    assert rows[C_GROUP]["participant_ids"] == [GROUPMATE]
    # A channel is not a conversation between people.
    assert rows[C_OPEN]["participant_ids"] == []


async def test_the_participants_cost_no_extra_mattermost_call(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.get(f"/api/mm/unread?account_id={acct.id}")

    assert r.status_code == 200, r.text
    assert mm.count("get_users_by_ids") == 1
    # One per group channel with something unread, as before.
    assert mm.count("list_channel_members") == 1


async def test_listing_treats_404_from_channels_as_no_channels(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    mm.channels_error = MattermostError("no channels", status_code=404)

    r = await logged_in_client.get(f"/api/mm/unread?account_id={acct.id}")

    assert r.status_code == 200, r.text
    assert r.json()["items"] == []


async def test_listing_surfaces_any_other_channel_list_error(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    mm.channels_error = MattermostError("upstream down", status_code=500)

    r = await logged_in_client.get(f"/api/mm/unread?account_id={acct.id}")

    assert r.status_code == 502


async def test_a_non_mattermost_failure_is_sanitized_before_it_reaches_the_client(
    logged_in_client, session, user_id, mm
):
    """The catch-all exists for what MattermostError does not wrap - an httpx or
    parsing error whose message carries the token and the server URL."""
    acct = await _seed_account(session, user_id)
    mm.channels_error = RuntimeError("GET https://mm.example failed, token=secret-abc")

    r = await logged_in_client.get(f"/api/mm/unread?account_id={acct.id}")

    assert r.status_code == 502
    assert r.json()["detail"] == "Mattermost gaf een fout terug (RuntimeError)."
    assert "secret-abc" not in r.text
    assert "mm.example" not in r.text


async def test_listing_without_crt_uses_total_counts(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)
    mm.crt_config = "disabled"

    r = await logged_in_client.get(f"/api/mm/unread?account_id={acct.id}")

    assert r.status_code == 200, r.text
    body = r.json()
    # The totals, not the root-only counts: 15 - 10 and mention_count, where the
    # CRT arithmetic on the same fixture yields 2 and 1.
    channel = next(row for row in body["items"] if row["channel_id"] == C_OPEN)
    assert channel["unread_count"] == 5
    assert channel["mention_count"] == 3
    # No threads on the row when CRT is off; the channel counts carry the
    # replies already, so adding them would count them twice.
    assert channel["threads"] == []


async def test_listing_resolves_crt_from_the_preference_when_config_defers(
    logged_in_client, session, user_id, mm, monkeypatch
):
    from waggle.integrations import mattermost as mm_module

    acct = await _seed_account(session, user_id)
    mm.crt_config = "default_off"

    async def fake_preference(self, user_id_, category, name):
        return "on"

    monkeypatch.setattr(mm_module.MattermostClient, "get_user_preference", fake_preference)

    r = await logged_in_client.get(f"/api/mm/unread?account_id={acct.id}")

    assert r.status_code == 200, r.text
    body = r.json()
    # The resolution reaches the rows: a row carries threads only under CRT.
    row = next(r for r in body["items"] if r["channel_id"] == C_OPEN)
    assert [t["id"] for t in row["threads"]] == [THREAD]


async def test_listing_reuses_the_cached_legs_between_polls(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)

    for _ in range(2):
        r = await logged_in_client.get(f"/api/mm/unread?account_id={acct.id}")
        assert r.status_code == 200, r.text

    # The legs that do not move between polls are fetched once, not per poll:
    # the Postvak polls every 30 seconds and one MM rate-limit bucket is shared
    # by every Waggle user behind one egress IP.
    assert mm.count("list_my_teams") == 1
    assert mm.count("list_sidebar_categories") == 1
    assert mm.count("list_channel_members") == 1
    # The counts themselves stay live.
    assert mm.count("list_my_channel_memberships") == 2
    assert mm.count("list_my_channels") == 2
    assert mm.count("list_unread_threads") == 2


async def test_listing_names_a_group_that_only_becomes_active_later(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    quiet = _id("cgrp2")
    mm.channels.append(
        MMChannelBrief(
            id=quiet,
            type="G",
            display_name="",
            name=_id("hash2"),
            team_id="",
            last_post_at=7_000,
            total_msg_count=3,
            total_msg_count_root=3,
        )
    )
    mm.memberships.append(
        MMChannelMembership(
            channel_id=quiet,
            msg_count=3,
            msg_count_root=3,
            mention_count=0,
            mention_count_root=0,
            last_viewed_at_ms=VIEWED_AT,
            muted=False,
        )
    )

    first = await logged_in_client.get(f"/api/mm/unread?account_id={acct.id}")
    assert first.status_code == 200, first.text
    assert quiet not in {row["channel_id"] for row in first.json()["items"]}

    mm.memberships[-1] = MMChannelMembership(
        channel_id=quiet,
        msg_count=1,
        msg_count_root=1,
        mention_count=0,
        mention_count_root=0,
        last_viewed_at_ms=VIEWED_AT,
        muted=False,
    )
    second = await logged_in_client.get(f"/api/mm/unread?account_id={acct.id}")

    assert second.status_code == 200, second.text
    rows = {row["channel_id"]: row for row in second.json()["items"]}
    assert rows[quiet]["display_name"] == "Mate Jansen"
    # The one already known was not fetched again.
    assert mm.count("list_channel_members") == 2


async def test_listing_counts_a_muted_channel_in_full_and_seeds_meelezen(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    mm.memberships[0] = MMChannelMembership(
        channel_id=C_OPEN,
        msg_count=10,
        msg_count_root=10,
        mention_count=1,
        mention_count_root=1,
        last_viewed_at_ms=VIEWED_AT,
        muted=True,
    )

    r = await logged_in_client.get(f"/api/mm/unread?account_id={acct.id}")

    assert r.status_code == 200, r.text
    row = next(row for row in r.json()["items"] if row["channel_id"] == C_OPEN)
    # Mattermost would show 0 here; the row counts the same as an unmuted one,
    # thread replies included, and lands in Meelezen whatever its category.
    assert row["unread_count"] == 4
    assert row["mention_count"] == 2
    assert row["muted"] is True
    assert row["priority"] == "feed"
    assert row["priority_source"] == "muted"


async def test_listing_rejects_a_foreign_account(logged_in_client, session, user_id, mm):
    r = await logged_in_client.get(f"/api/mm/unread?account_id={uuid.uuid4()}")

    assert r.status_code == 404
    assert mm.calls == []


async def test_listing_surfaces_an_invalid_token_as_401(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)
    mm.verify_error = MattermostTokenInvalidError("unauthorized")

    r = await logged_in_client.get(f"/api/mm/unread?account_id={acct.id}")

    assert r.status_code == 401


async def test_listing_sanitizes_an_upstream_error(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)
    mm.verify_error = MattermostError("boom: token=secret https://mm.example", status_code=500)

    r = await logged_in_client.get(f"/api/mm/unread?account_id={acct.id}")

    assert r.status_code == 502
    detail = r.json()["detail"]
    assert "secret" not in detail
    assert "mm.example" not in detail


# ------------------------------------------------------- channel posts ----


async def test_channel_posts_returns_the_unread_window(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.get(f"/api/mm/unread/channels/{C_OPEN}/posts?account_id={acct.id}")

    assert r.status_code == 200, r.text
    body = r.json()
    assert body["channel_id"] == C_OPEN
    assert body["unread_count"] == 2
    assert [m["post_id"] for m in body["messages"]] == [P_OLD, P_NEW]
    # Only the post newer than last_viewed_at counts as unread.
    assert body["unread_post_ids"] == [P_NEW]
    # The Postvak starts at the first unread message: context is opt-in.
    assert mm.unread_limits == (0, 30)
    # The fake's PostList names no prev_post_id: nothing older to offer.
    assert body["has_earlier"] is False


async def test_channel_posts_under_crt_asks_for_root_posts_only(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.get(f"/api/mm/unread/channels/{C_OPEN}/posts?account_id={acct.id}")

    assert r.status_code == 200, r.text
    assert mm.unread_collapsed is True
    assert r.json()["collapsed_threads"] is True


async def test_channel_posts_under_crt_carries_a_roots_thread_state(
    logged_in_client, session, user_id, mm
):
    """What a root needs to offer a thread nobody follows: the count, the last
    reply and whether you follow it. Absent on a root without replies."""
    acct = await _seed_account(session, user_id)
    root = {
        **_post(P_NEW, 9_000),
        "reply_count": 2,
        "last_reply_at": 1_700_000_000_000,
        "is_following": False,
    }
    posts = [_post(P_OLD, 4_000), root]
    mm.unread_page = {"order": [p["id"] for p in posts], "posts": {p["id"]: p for p in posts}}

    r = await logged_in_client.get(f"/api/mm/unread/channels/{C_OPEN}/posts?account_id={acct.id}")

    assert r.status_code == 200, r.text
    by_id = {m["post_id"]: m for m in r.json()["messages"]}
    assert by_id[P_NEW]["reply_count"] == 2
    assert by_id[P_NEW]["last_reply_at"] == "2023-11-14T22:13:20+00:00"
    assert by_id[P_NEW]["is_following"] is False
    assert by_id[P_OLD]["last_reply_at"] is None
    assert by_id[P_OLD]["is_following"] is None


async def test_channel_posts_without_crt_asks_for_the_replies_too(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    mm.crt_config = "disabled"

    r = await logged_in_client.get(f"/api/mm/unread/channels/{C_OPEN}/posts?account_id={acct.id}")

    assert r.status_code == 200, r.text
    assert mm.unread_collapsed is False
    assert r.json()["collapsed_threads"] is False


async def test_channel_posts_says_when_mattermost_has_older_posts(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    posts = [_post(P_NEW, 9_000)]
    mm.unread_page = {
        "order": [p["id"] for p in posts],
        "posts": {p["id"]: p for p in posts},
        "prev_post_id": P_OLD,
    }

    r = await logged_in_client.get(f"/api/mm/unread/channels/{C_OPEN}/posts?account_id={acct.id}")

    assert r.status_code == 200, r.text
    assert r.json()["has_earlier"] is True


async def test_channel_posts_with_nothing_unread_never_asks_mattermost(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.get(f"/api/mm/unread/channels/{C_READ}/posts?account_id={acct.id}")

    assert r.status_code == 200, r.text
    body = r.json()
    assert body["unread_count"] == 0
    assert body["messages"] == []
    assert body["unread_post_ids"] == []
    assert body["has_earlier"] is False
    # posts/unread falls back to recent read history, so it must not be called.
    assert not mm.called("get_unread_posts")


async def test_channel_posts_opens_a_muted_channel_on_its_unread(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    mm.memberships[0] = MMChannelMembership(
        channel_id=C_OPEN,
        msg_count=10,
        msg_count_root=10,
        mention_count=1,
        mention_count_root=1,
        last_viewed_at_ms=VIEWED_AT,
        muted=True,
    )

    r = await logged_in_client.get(f"/api/mm/unread/channels/{C_OPEN}/posts?account_id={acct.id}")

    assert r.status_code == 200, r.text
    body = r.json()
    assert body["unread_count"] == 2
    assert body["unread_post_ids"] == [P_NEW]
    assert mm.called("get_unread_posts")


def _never_opened(fake: FakeMM) -> None:
    """A member someone else added: cursor and counts all start at zero."""
    fake.memberships[0] = MMChannelMembership(
        channel_id=C_OPEN,
        msg_count=0,
        msg_count_root=0,
        mention_count=1,
        mention_count_root=1,
        last_viewed_at_ms=0,
        muted=False,
    )
    # posts/unread answers cursor 0 with an empty list.
    fake.unread_page = {"order": [], "posts": {}}


async def test_channel_posts_of_a_never_opened_channel_come_from_the_newest_page(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    _never_opened(mm)
    added = {**_post(P_OLD, 4_000), "type": "system_add_to_channel"}
    posts = [_post(P_NEW, 9_000), added]
    mm.channel_page = {
        "order": [p["id"] for p in posts],
        "posts": {p["id"]: p for p in posts},
        "prev_post_id": "",
    }

    r = await logged_in_client.get(f"/api/mm/unread/channels/{C_OPEN}/posts?account_id={acct.id}")

    assert r.status_code == 200, r.text
    body = r.json()
    assert [m["post_id"] for m in body["messages"]] == [P_OLD, P_NEW]
    # Cursor 0: everything is unread, the "you were added" message included.
    assert body["unread_post_ids"] == [P_OLD, P_NEW]
    assert body["has_earlier"] is False
    assert not mm.called("get_unread_posts")
    assert mm.channel_page_args == {
        "before": None,
        "after": None,
        "per_page": 30,
        "collapsed_threads": True,
    }


async def test_channel_posts_of_a_never_opened_channel_widen_with_earlier_and_follow_crt(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    _never_opened(mm)
    mm.crt_config = "disabled"
    posts = [_post(P_NEW, 9_000)]
    mm.channel_page = {
        "order": [p["id"] for p in posts],
        "posts": {p["id"]: p for p in posts},
        "prev_post_id": P_OLD,
    }

    r = await logged_in_client.get(
        f"/api/mm/unread/channels/{C_OPEN}/posts?account_id={acct.id}"
        "&limit_before=180&limit_after=60"
    )

    assert r.status_code == 200, r.text
    assert r.json()["has_earlier"] is True
    assert mm.channel_page_args is not None
    assert mm.channel_page_args["per_page"] == 200
    assert mm.channel_page_args["collapsed_threads"] is False


async def test_channel_posts_treats_a_membership_without_a_channel_as_read(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.get(f"/api/mm/unread/channels/{C_ORPHAN}/posts?account_id={acct.id}")

    assert r.status_code == 200, r.text
    assert r.json()["unread_count"] == 0
    assert not mm.called("get_unread_posts")


async def test_channel_posts_does_not_label_read_history_as_unread(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    old = [_post(P_OLD, 1_000), _post(P_FOREIGN, 2_000)]
    mm.unread_page = {"order": [p["id"] for p in old], "posts": {p["id"]: p for p in old}}

    r = await logged_in_client.get(f"/api/mm/unread/channels/{C_OPEN}/posts?account_id={acct.id}")

    assert r.status_code == 200, r.text
    body = r.json()
    assert body["unread_post_ids"] == []


async def test_channel_posts_counts_your_own_post_past_the_cursor_as_unread(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    posts = [_post(P_OLD, 4_000), {**_post(P_NEW, 9_000), "user_id": ME}]
    mm.unread_page = {"order": [p["id"] for p in posts], "posts": {p["id"]: p for p in posts}}

    r = await logged_in_client.get(f"/api/mm/unread/channels/{C_OPEN}/posts?account_id={acct.id}")

    assert r.status_code == 200, r.text
    body = r.json()
    # Mattermost counts it, so the Postvak must be able to move the cursor past it.
    assert body["unread_post_ids"] == [P_NEW]


async def test_channel_posts_404s_a_channel_the_user_is_not_in(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.get(
        f"/api/mm/unread/channels/{C_FOREIGN}/posts?account_id={acct.id}"
    )

    assert r.status_code == 404
    # 404, not 403: the answer must not confirm the channel exists.
    assert r.json()["detail"] == "channel not found"
    # The name cache is not keyed per tenant, so no lookup may touch this id.
    assert not mm.called("get_unread_posts")
    assert not mm.called("list_my_channels")
    assert not mm.called("get_users_by_ids")


@pytest.mark.parametrize("bad", ["short", "CAPITALS0000000000000000000", "with-dash-0000000000000"])
async def test_channel_posts_rejects_a_malformed_id_before_any_call(
    logged_in_client, session, user_id, mm, bad
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.get(f"/api/mm/unread/channels/{bad}/posts?account_id={acct.id}")

    assert r.status_code == 422
    assert mm.calls == []


async def test_channel_posts_rejects_a_foreign_account(logged_in_client, session, user_id, mm):
    r = await logged_in_client.get(
        f"/api/mm/unread/channels/{C_OPEN}/posts?account_id={uuid.uuid4()}"
    )

    assert r.status_code == 404
    assert mm.calls == []


# --------------------------------------------------------- thread posts ----


async def test_thread_posts_returns_the_replies(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.get(
        f"/api/mm/unread/threads/{THREAD}/posts?account_id={acct.id}&channel_id={C_OPEN}"
    )

    assert r.status_code == 200, r.text
    body = r.json()
    assert body["thread_id"] == THREAD
    assert body["channel_id"] == C_OPEN
    assert [m["post_id"] for m in body["messages"]] == [THREAD, P_NEW]
    assert body["unread_post_ids"] == [P_NEW]


async def test_thread_posts_splits_on_the_thread_cursor_not_the_channel_one(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    # The channel was read at 5000 and the thread only at 2000, so the reply
    # from 3000 is still unread - CRT keeps the two cursors apart.
    mm.threads[0] = replace(mm.threads[0], last_viewed_at_ms=2_000)

    r = await logged_in_client.get(
        f"/api/mm/unread/threads/{THREAD}/posts?account_id={acct.id}&channel_id={C_OPEN}"
    )

    assert r.status_code == 200, r.text
    body = r.json()
    assert body["unread_post_ids"] == [THREAD, P_NEW]


async def test_thread_posts_without_crt_splits_on_the_channel_cursor(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    mm.crt_config = "disabled"
    mm.threads[0] = replace(mm.threads[0], last_viewed_at_ms=2_000)

    r = await logged_in_client.get(
        f"/api/mm/unread/threads/{THREAD}/posts?account_id={acct.id}&channel_id={C_OPEN}"
    )

    assert r.status_code == 200, r.text
    body = r.json()
    # Without CRT a thread has no read state of its own.
    assert body["unread_post_ids"] == [P_NEW]
    assert not mm.called("list_unread_threads")


async def test_thread_posts_counts_your_own_reply_past_the_cursor_as_unread(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    mm.thread_posts = [
        _post(THREAD, 3_000),
        {**_post(P_NEW, 9_000, root_id=THREAD), "user_id": ME},
    ]

    r = await logged_in_client.get(
        f"/api/mm/unread/threads/{THREAD}/posts?account_id={acct.id}&channel_id={C_OPEN}"
    )

    assert r.status_code == 200, r.text
    assert r.json()["unread_post_ids"] == [P_NEW]


async def test_thread_posts_reads_as_read_when_the_unread_list_dropped_it(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    mm.threads = []

    r = await logged_in_client.get(
        f"/api/mm/unread/threads/{THREAD}/posts?account_id={acct.id}&channel_id={C_OPEN}"
    )

    assert r.status_code == 200, r.text
    body = r.json()
    assert body["unread_post_ids"] == []


async def test_thread_posts_for_an_account_in_no_team_reads_as_read(
    logged_in_client, session, user_id, mm, monkeypatch
):
    from waggle.integrations import mattermost as mm_module

    acct = await _seed_account(session, user_id)
    mm.thread_posts = [
        _post(THREAD, 3_000, channel_id=C_DM),
        _post(P_NEW, 9_000, channel_id=C_DM, root_id=THREAD),
    ]

    async def no_teams(self, ttl=300.0):
        return []

    monkeypatch.setattr(mm_module.MattermostClient, "list_my_teams", no_teams)

    r = await logged_in_client.get(
        f"/api/mm/unread/threads/{THREAD}/posts?account_id={acct.id}&channel_id={C_DM}"
    )

    assert r.status_code == 200, r.text
    # No team means no thread membership to read; nothing is claimed unread.
    assert r.json()["unread_post_ids"] == []
    assert not mm.called("list_unread_threads")


async def test_thread_posts_404s_a_channel_the_user_is_not_in(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.get(
        f"/api/mm/unread/threads/{THREAD}/posts?account_id={acct.id}&channel_id={C_FOREIGN}"
    )

    assert r.status_code == 404
    assert not mm.called("get_thread")
    assert not mm.called("get_users_by_ids")


async def test_thread_posts_rejects_a_thread_from_another_channel(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    mm.thread_posts = [_post(THREAD, 3_000, channel_id=C_FOREIGN)]

    r = await logged_in_client.get(
        f"/api/mm/unread/threads/{THREAD}/posts?account_id={acct.id}&channel_id={C_OPEN}"
    )

    assert r.status_code == 400


# ---------------------------------------------------------- read cursor ----


async def test_channel_read_moves_the_cursor_and_returns_the_previous_one(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post(
        f"/api/mm/unread/channels/{C_OPEN}/read",
        json={"account_id": str(acct.id), "post_id": P_NEW},
    )

    assert r.status_code == 200, r.text
    body = r.json()
    assert body["channel_id"] == C_OPEN
    assert body["previous_last_viewed_at"] == VIEWED_AT
    # The response echoes the request, so only the recorded call proves what was
    # written: our own user id first, then the post the caller named.
    assert ("set_post_unread", (ME, P_NEW)) in mm.calls


async def test_channel_read_writes_the_post_the_caller_named_not_the_newest(
    logged_in_client, session, user_id, mm
):
    """`set_post_unread` makes the named post the *first unread* one, so the
    cursor has to carry the oldest post the user did not see. A newer post
    exists here; naming it instead would swallow everything before it."""
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post(
        f"/api/mm/unread/channels/{C_OPEN}/read",
        json={"account_id": str(acct.id), "post_id": P_OLD},
    )

    assert r.status_code == 200, r.text
    assert ("set_post_unread", (ME, P_OLD)) in mm.calls
    assert ("set_post_unread", (ME, P_NEW)) not in mm.calls


async def test_channel_read_of_a_reply_names_the_reply_not_its_thread_root(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post(
        f"/api/mm/unread/channels/{C_OPEN}/read",
        json={"account_id": str(acct.id), "post_id": P_REPLY},
    )

    assert r.status_code == 200, r.text
    assert ("set_post_unread", (ME, P_REPLY)) in mm.calls
    assert ("set_post_unread", (ME, THREAD)) not in mm.calls


async def test_channel_read_refuses_a_post_from_another_channel(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post(
        f"/api/mm/unread/channels/{C_OPEN}/read",
        json={"account_id": str(acct.id), "post_id": P_FOREIGN},
    )

    assert r.status_code == 400
    assert not mm.called("set_post_unread")


async def test_channel_read_404s_a_channel_the_user_is_not_in(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post(
        f"/api/mm/unread/channels/{C_FOREIGN}/read",
        json={"account_id": str(acct.id), "post_id": P_NEW},
    )

    assert r.status_code == 404
    assert not mm.called("get_post")
    assert not mm.called("set_post_unread")


async def test_channel_read_rejects_a_malformed_post_id(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post(
        f"/api/mm/unread/channels/{C_OPEN}/read",
        json={"account_id": str(acct.id), "post_id": "NOPE"},
    )

    assert r.status_code == 422
    assert mm.calls == []


async def test_channel_read_all_marks_the_channel_and_returns_the_previous_cursor(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post(
        f"/api/mm/unread/channels/{C_OPEN}/read-all",
        json={"account_id": str(acct.id)},
    )

    assert r.status_code == 200, r.text
    body = r.json()
    assert body["channel_id"] == C_OPEN
    assert body["previous_last_viewed_at"] == VIEWED_AT
    assert ("mark_channel_read", (ME, C_OPEN)) in mm.calls


async def test_channel_read_all_404s_a_channel_the_user_is_not_in(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post(
        f"/api/mm/unread/channels/{C_FOREIGN}/read-all",
        json={"account_id": str(acct.id)},
    )

    assert r.status_code == 404
    assert not mm.called("mark_channel_read")


async def test_channel_read_all_rejects_a_malformed_channel_id(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post(
        "/api/mm/unread/channels/NOPE/read-all",
        json={"account_id": str(acct.id)},
    )

    assert r.status_code == 422
    assert mm.calls == []


async def test_channel_read_all_rejects_a_foreign_account(logged_in_client, session, user_id, mm):
    r = await logged_in_client.post(
        f"/api/mm/unread/channels/{C_OPEN}/read-all",
        json={"account_id": str(uuid.uuid4())},
    )

    assert r.status_code == 404
    assert mm.calls == []


async def test_channel_read_all_surfaces_an_invalid_token_as_401(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    mm.verify_error = MattermostTokenInvalidError("unauthorized")

    r = await logged_in_client.post(
        f"/api/mm/unread/channels/{C_OPEN}/read-all",
        json={"account_id": str(acct.id)},
    )

    assert r.status_code == 401


async def test_channel_read_all_sanitizes_an_upstream_error(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)
    mm.verify_error = MattermostError("boom: token=secret https://mm.example", status_code=500)

    r = await logged_in_client.post(
        f"/api/mm/unread/channels/{C_OPEN}/read-all",
        json={"account_id": str(acct.id)},
    )

    assert r.status_code == 502
    detail = r.json()["detail"]
    assert "secret" not in detail
    assert "mm.example" not in detail


async def test_thread_read_moves_the_cursor_and_returns_the_previous_one(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post(
        f"/api/mm/unread/threads/{THREAD}/read",
        json={"account_id": str(acct.id), "channel_id": C_OPEN, "timestamp": 9_500},
    )

    assert r.status_code == 200, r.text
    body = r.json()
    assert body["previous_last_viewed_at"] == VIEWED_AT
    # The bound is the point: a 0 here would mark the thread read from the epoch.
    assert ("mark_thread_read", (ME, TEAM, THREAD, 9_500)) in mm.calls


async def test_thread_read_for_a_dm_thread_uses_a_team_the_user_is_in(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    mm.threads = []
    mm.post_channels[THREAD] = C_DM

    r = await logged_in_client.post(
        f"/api/mm/unread/threads/{THREAD}/read",
        json={"account_id": str(acct.id), "channel_id": C_DM, "timestamp": 9_500},
    )

    assert r.status_code == 200, r.text
    # No stored cursor for an unlisted thread; 0 is a valid undo target.
    assert r.json()["previous_last_viewed_at"] == 0
    assert ("mark_thread_read", (ME, TEAM, THREAD, 9_500)) in mm.calls


async def test_thread_read_404s_a_channel_the_user_is_not_in(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post(
        f"/api/mm/unread/threads/{THREAD}/read",
        json={"account_id": str(acct.id), "channel_id": C_FOREIGN, "timestamp": 9_500},
    )

    assert r.status_code == 404
    assert not mm.called("mark_thread_read")


async def test_thread_read_rejects_a_thread_from_another_channel(
    logged_in_client, session, user_id, mm
):
    """Membership on the claimed channel says nothing about where the thread
    lives; the posts endpoint refuses this and the write has to as well."""
    acct = await _seed_account(session, user_id)
    mm.post_channels[THREAD] = C_OPEN

    r = await logged_in_client.post(
        f"/api/mm/unread/threads/{THREAD}/read",
        json={"account_id": str(acct.id), "channel_id": C_DM, "timestamp": 9_500},
    )

    assert r.status_code == 400
    assert r.json()["detail"] == "thread is not in this channel"
    assert not mm.called("mark_thread_read")


async def test_thread_read_rejects_a_reply(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post(
        f"/api/mm/unread/threads/{P_REPLY}/read",
        json={"account_id": str(acct.id), "channel_id": C_OPEN, "timestamp": 9_500},
    )

    assert r.status_code == 400
    assert not mm.called("mark_thread_read")


async def test_thread_read_needs_a_team(logged_in_client, session, user_id, mm, monkeypatch):
    from waggle.integrations import mattermost as mm_module

    acct = await _seed_account(session, user_id)
    mm.post_channels[THREAD] = C_DM

    async def no_teams(self, ttl=300.0):
        return []

    monkeypatch.setattr(mm_module.MattermostClient, "list_my_teams", no_teams)

    r = await logged_in_client.post(
        f"/api/mm/unread/threads/{THREAD}/read",
        json={"account_id": str(acct.id), "channel_id": C_DM, "timestamp": 9_500},
    )

    assert r.status_code == 400
    assert r.json()["detail"] == "no team for this account"
    assert not mm.called("mark_thread_read")


# ---------------------------------------------------------- follow settings ----


@pytest.mark.parametrize("following", [True, False])
async def test_thread_following_writes_the_thread_in_the_channels_team(
    logged_in_client, session, user_id, mm, following
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.put(
        f"/api/mm/unread/threads/{THREAD}/following",
        json={"account_id": str(acct.id), "channel_id": C_OPEN, "following": following},
    )

    assert r.status_code == 200, r.text
    assert r.json() == {"thread_id": THREAD, "following": following}
    assert ("set_thread_following", (ME, TEAM, THREAD)) in mm.calls
    assert ("set_thread_following:following", (following,)) in mm.calls


async def test_thread_following_404s_a_channel_the_user_is_not_in(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.put(
        f"/api/mm/unread/threads/{THREAD}/following",
        json={"account_id": str(acct.id), "channel_id": C_FOREIGN, "following": True},
    )

    assert r.status_code == 404
    # Refused before the thread is looked at: naming it may not reveal anything.
    assert not mm.called("get_post")
    assert not mm.called("set_thread_following")


async def test_thread_following_rejects_a_thread_from_another_channel(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    mm.post_channels[THREAD] = C_OPEN

    r = await logged_in_client.put(
        f"/api/mm/unread/threads/{THREAD}/following",
        json={"account_id": str(acct.id), "channel_id": C_DM, "following": True},
    )

    assert r.status_code == 400
    assert not mm.called("set_thread_following")


async def test_thread_following_rejects_a_reply(logged_in_client, session, user_id, mm):
    """A thread is named by its root. Mattermost would make a membership row
    for the reply's id, which no thread listing ever returns."""
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.put(
        f"/api/mm/unread/threads/{P_REPLY}/following",
        json={"account_id": str(acct.id), "channel_id": C_OPEN, "following": True},
    )

    assert r.status_code == 400
    assert not mm.called("set_thread_following")


async def test_thread_following_needs_a_team(logged_in_client, session, user_id, mm, monkeypatch):
    from waggle.integrations import mattermost as mm_module

    acct = await _seed_account(session, user_id)
    mm.post_channels[THREAD] = C_DM

    async def no_teams(self, ttl=300.0):
        return []

    monkeypatch.setattr(mm_module.MattermostClient, "list_my_teams", no_teams)

    r = await logged_in_client.put(
        f"/api/mm/unread/threads/{THREAD}/following",
        json={"account_id": str(acct.id), "channel_id": C_DM, "following": True},
    )

    assert r.status_code == 400
    assert r.json()["detail"] == "no team for this account"
    assert not mm.called("set_thread_following")


@pytest.mark.parametrize("enabled", [True, False])
async def test_auto_follow_writes_the_channels_setting(
    logged_in_client, session, user_id, mm, enabled
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.put(
        f"/api/mm/unread/channels/{C_OPEN}/auto-follow-threads",
        json={"account_id": str(acct.id), "enabled": enabled},
    )

    assert r.status_code == 200, r.text
    assert r.json() == {"channel_id": C_OPEN, "enabled": enabled}
    assert ("set_channel_auto_follow_threads", (ME, C_OPEN)) in mm.calls
    assert ("set_channel_auto_follow_threads:enabled", (enabled,)) in mm.calls


async def test_auto_follow_404s_a_channel_the_user_is_not_in(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.put(
        f"/api/mm/unread/channels/{C_FOREIGN}/auto-follow-threads",
        json={"account_id": str(acct.id), "enabled": True},
    )

    assert r.status_code == 404
    assert not mm.called("set_channel_auto_follow_threads")


@pytest.mark.parametrize(
    ("path", "body"),
    [
        (f"/api/mm/unread/threads/{THREAD}/following", {"channel_id": C_OPEN, "following": True}),
        (f"/api/mm/unread/channels/{C_OPEN}/auto-follow-threads", {"enabled": True}),
    ],
)
async def test_follow_settings_are_refused_in_read_only_mode(
    logged_in_client, session, user_id, mm, monkeypatch, path, body
):
    acct = await _seed_account(session, user_id)
    monkeypatch.setenv("WAGGLE_DRY_RUN", "1")
    get_settings.cache_clear()
    try:
        r = await logged_in_client.put(path, json={"account_id": str(acct.id), **body})
    finally:
        monkeypatch.setenv("WAGGLE_DRY_RUN", "0")
        get_settings.cache_clear()

    assert r.status_code == 503
    assert not mm.called("set_thread_following")
    assert not mm.called("set_channel_auto_follow_threads")


async def test_read_endpoints_surface_an_invalid_token_as_401(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    mm.verify_error = MattermostTokenInvalidError("unauthorized")

    r = await logged_in_client.post(
        f"/api/mm/unread/channels/{C_OPEN}/read",
        json={"account_id": str(acct.id), "post_id": P_NEW},
    )

    assert r.status_code == 401
    # The same sentence the reply and reaction endpoints raise: one row, one
    # instruction, whichever action the user reached for.
    assert r.json()["detail"] == RECONNECT_REQUIRED_DETAIL


async def test_a_permanent_rejection_keeps_its_status_instead_of_becoming_a_502(
    logged_in_client, session, user_id, mm
):
    """A 403 from Mattermost is not an upstream outage: flattening it to 502
    tells the user to try again at something that will never work."""
    acct = await _seed_account(session, user_id)
    mm.verify_error = MattermostError("forbidden", status_code=403)

    r = await logged_in_client.post(
        f"/api/mm/unread/channels/{C_OPEN}/read",
        json={"account_id": str(acct.id), "post_id": P_NEW},
    )

    assert r.status_code == 403
    assert r.json()["detail"] == PERMANENT_MM_DETAIL[403]
