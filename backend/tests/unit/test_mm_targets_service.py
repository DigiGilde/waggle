"""Unit tests for mm_targets_service: target composition + ordering + DM name
hydration + archived filter, the per-(user,account) cache and refresh cooldown,
invalidate, and the people fan-out (team validation, dedupe, cap)."""

from __future__ import annotations

import asyncio

import pytest
from cachetools import TTLCache

from waggle.integrations.mattermost import (
    MMChannel,
    MMChannelBrief,
    MMChannelMembership,
    MMSidebarCategory,
    MMTeam,
    MMUser,
    MMUserAutocomplete,
    MMUserShort,
)
from waggle.services import mm_targets_service as svc


@pytest.fixture(autouse=True)
def _clear_cache():
    svc._cache.clear()
    svc._last_refresh.clear()
    yield
    svc._cache.clear()
    svc._last_refresh.clear()


class _FakeClient:
    def __init__(
        self,
        *,
        me="me",
        teams=None,
        channels=None,
        members=None,
        muted=(),
        users=None,
        people=None,
        members_of=None,
        user_shorts=None,
        categories=None,
        team_order=None,
    ):
        self.me = me
        self.teams = teams or []
        self.channels = channels or []
        self.members = members or {}
        self.muted = set(muted)
        self.users = users or {}
        self.people = people or {}
        self.members_of = members_of or {}  # team_id -> set of member user ids
        self.user_shorts = user_shorts or {}
        self.categories = categories or {}  # team_id -> list of MMSidebarCategory
        self.team_order = team_order or []
        self.calls: dict[str, int] = {}

    def _tick(self, name: str) -> None:
        self.calls[name] = self.calls.get(name, 0) + 1

    async def verify_token(self):
        self._tick("verify_token")
        return MMUser(id=self.me, username="me", display_name="Me")

    async def is_team_member(self, team_id, user_id):
        self._tick("is_team_member")
        return user_id in self.members_of.get(team_id, set())

    async def create_direct_channel(self, my_id, other_id):
        self._tick("create_direct_channel")
        return MMChannel(
            id=f"dm-{other_id}", name=f"{my_id}__{other_id}", display_name="", team_id="", type="D"
        )

    async def get_user_short(self, user_id, ttl=3600.0):
        self._tick("get_user_short")
        return self.user_shorts.get(
            user_id, MMUserShort(id=user_id, username="u", display_name="U")
        )

    async def list_my_teams(self):
        self._tick("list_my_teams")
        return self.teams

    async def list_sidebar_categories(self, user_id, team_id):
        assert user_id == self.me
        self._tick("list_sidebar_categories")
        return self.categories.get(team_id, [])

    async def get_team_order(self, user_id):
        assert user_id == self.me
        self._tick("get_team_order")
        return self.team_order

    async def list_my_channels(self):
        self._tick("list_my_channels")
        return self.channels

    async def list_my_channel_memberships(self):
        self._tick("list_my_channel_memberships")
        return [
            MMChannelMembership(
                channel_id=cid,
                msg_count=0,
                msg_count_root=0,
                mention_count=0,
                mention_count_root=0,
                last_viewed_at_ms=viewed,
                muted=cid in self.muted,
            )
            for cid, viewed in self.members.items()
        ]

    async def get_users_by_ids(self, ids):
        self._tick("get_users_by_ids")
        return {i: self.users[i] for i in ids if i in self.users}

    async def search_people(self, query, *, team_id=None, limit=20):
        self._tick("search_people")
        return self.people.get(team_id, [])[:limit]


def _chan(cid, ctype, name="", display="", team="", last_post=0, delete=0) -> MMChannelBrief:
    return MMChannelBrief(
        id=cid,
        type=ctype,
        display_name=display,
        name=name,
        team_id=team,
        last_post_at=last_post,
        delete_at=delete,
    )


# --- targets: composition, ordering, DM hydration, archived filter ----------


@pytest.mark.asyncio
async def test_get_targets_composes_channels_conversations_and_orders() -> None:
    client = _FakeClient(
        me="me",
        teams=[MMTeam(id="t1", name="dev", display_name="Dev Team")],
        channels=[
            _chan("c1", "O", display="Zzz Channel", team="t1", last_post=100),
            _chan("c2", "P", display="Aaa Private", team="t1", last_post=100),
            _chan("d1", "D", name="me__u9", last_post=500),
            _chan("g1", "G", display="Group Chat", last_post=50),
            _chan("arch", "O", display="Archived", team="t1", delete=999),  # filtered
        ],
        members={"c1": 3000, "c2": 3000, "d1": 0, "g1": 0},
        users={
            "u9": {
                "first_name": "Noor",
                "last_name": "B",
                "username": "noor.b",
                "last_picture_update": 42,
            }
        },
    )
    targets = await svc.get_targets(client, "me", "acc-1", refresh=False)
    ids = [t.channel_id for t in targets]
    # Archived dropped.
    assert "arch" not in ids
    # c1 and c2 viewed at 3000 (desc last_viewed then alpha) -> Aaa before Zzz.
    # d1/g1 never-viewed (0) -> ordered by last_post desc: d1(500) before g1(50).
    assert ids == ["c2", "c1", "d1", "g1"]
    # DM hydration: d1's display + avatar come from the other user u9.
    d1 = next(t for t in targets if t.channel_id == "d1")
    assert (d1.kind, d1.channel_type) == ("conversation", "D")
    assert (d1.display_name, d1.mm_user_id, d1.avatar_version) == ("Noor B", "u9", 42)
    assert d1.username == "noor.b"
    # Channel target carries team name; conversation does not.
    c2 = next(t for t in targets if t.channel_id == "c2")
    assert (c2.kind, c2.team_display_name) == ("channel", "Dev Team")
    g1 = next(t for t in targets if t.channel_id == "g1")
    assert (g1.team_display_name, g1.display_name) == (None, "Group Chat")


@pytest.mark.asyncio
async def test_get_targets_says_which_channels_and_conversations_are_muted() -> None:
    client = _FakeClient(
        me="me",
        channels=[
            _chan("c1", "O", display="Loud"),
            _chan("c2", "P", display="Quiet"),
            _chan("d1", "D", name="me__u9"),
            _chan("g1", "G", display="Group"),
            _chan("c3", "O", display="No membership row"),
        ],
        members={"c1": 1, "c2": 1, "d1": 1, "g1": 1},
        muted={"c2", "d1", "g1"},
    )
    targets = await svc.get_targets(client, "me", "acc-1", refresh=False)
    assert {t.channel_id: t.muted for t in targets} == {
        "c1": False,
        "c2": True,
        "d1": True,
        "g1": True,
        "c3": False,
    }


@pytest.mark.asyncio
async def test_get_targets_dm_without_hydration_falls_back() -> None:
    client = _FakeClient(
        me="me",
        channels=[_chan("d1", "D", name="me__ghost")],  # ghost not in users
        members={},
        users={},
    )
    targets = await svc.get_targets(client, "me", "acc-1", refresh=False)
    assert targets[0].display_name == "Direct bericht"
    assert (targets[0].mm_user_id, targets[0].username) == ("ghost", None)


@pytest.mark.asyncio
async def test_get_targets_malformed_dm_name_and_unknown_type_dropped() -> None:
    client = _FakeClient(
        me="me",
        channels=[
            _chan("dbad", "D", name="single"),  # not a two-id DM name -> no other
            _chan("x1", "X", display="Weird"),  # unknown type -> dropped from whitelist
        ],
        members={},
        users={},
    )
    targets = await svc.get_targets(client, "me", "acc-1", refresh=False)
    ids = {t.channel_id for t in targets}
    assert "x1" not in ids
    dbad = next(t for t in targets if t.channel_id == "dbad")
    assert (dbad.display_name, dbad.mm_user_id) == ("Direct bericht", None)


@pytest.mark.asyncio
async def test_get_targets_caches_and_refresh_cooldown() -> None:
    client = _FakeClient(me="me", channels=[_chan("c1", "O", display="One", last_post=1)])
    first = await svc.get_targets(client, "me", "acc-1", refresh=False)
    assert [t.channel_id for t in first] == ["c1"]
    assert client.calls["list_my_channels"] == 1

    # Second non-refresh call is served from cache (no new MM calls).
    await svc.get_targets(client, "me", "acc-1", refresh=False)
    assert client.calls["list_my_channels"] == 1

    # refresh=True forces a fetch (cooldown starts) and picks up the new channel.
    client.channels = [
        _chan("c1", "O", display="One", last_post=1),
        _chan("c2", "O", display="Two", last_post=1),
    ]
    refreshed = await svc.get_targets(client, "me", "acc-1", refresh=True)
    assert {t.channel_id for t in refreshed} == {"c1", "c2"}
    assert client.calls["list_my_channels"] == 2

    # A second refresh within the cooldown window is ignored -> cached list.
    client.channels.append(_chan("c3", "O", display="Three", last_post=1))
    cooled = await svc.get_targets(client, "me", "acc-1", refresh=True)
    assert {t.channel_id for t in cooled} == {"c1", "c2"}
    assert client.calls["list_my_channels"] == 2


@pytest.mark.asyncio
async def test_a_forced_target_refresh_does_not_extend_the_postvak_legs() -> None:
    """The two halves of an entry expire on their own clock.

    A forced ?refresh=1 fetches targets only. Re-inserting the entry to buy them
    a fresh TTL would carry the untouched Postvak legs along, so the sidebar seed
    could stay cached far past the 300 seconds its docstring promises.
    """
    clock = {"t": 0.0}
    monkeypatch_cache = TTLCache(maxsize=10, ttl=svc._TTL, timer=lambda: clock["t"])
    original_cache, original_clock = svc._cache, svc.monotonic
    svc._cache = monkeypatch_cache
    svc.monotonic = lambda: clock["t"]
    try:
        client = _FakeClient(
            me="me",
            teams=[MMTeam(id="t1", name="dev", display_name="Dev Team")],
            channels=[_chan("c1", "O", display="One", team="t1", last_post=1)],
        )
        await svc.get_postvak_context(client, "me", "acc-1", my_id="me")
        await svc.get_targets(client, "me", "acc-1", refresh=False)
        assert client.calls["list_my_teams"] == 2  # one per leg

        clock["t"] = svc._TTL - 10
        await svc.get_targets(client, "me", "acc-1", refresh=True)

        # Past the entry's own TTL: the legs the refresh did not touch are gone.
        clock["t"] = svc._TTL + 10
        await svc.get_postvak_context(client, "me", "acc-1", my_id="me")
        assert client.calls["list_my_teams"] == 4
    finally:
        svc._cache, svc.monotonic = original_cache, original_clock


@pytest.mark.asyncio
async def test_invalidate_drops_user_cache_only() -> None:
    client = _FakeClient(me="me", channels=[_chan("c1", "O", display="One")])
    await svc.get_targets(client, "u-a", "acc-1", refresh=True)
    await svc.get_targets(client, "u-b", "acc-1", refresh=True)
    assert ("u-a", "acc-1") in svc._cache
    assert ("u-b", "acc-1") in svc._cache

    svc.invalidate("u-a")
    assert ("u-a", "acc-1") not in svc._cache
    assert ("u-a", "acc-1") not in svc._last_refresh
    # Other user's cache is untouched.
    assert ("u-b", "acc-1") in svc._cache


# --- the sidebar arrangement --------------------------------------------------


def _category(cid, ctype, team, *, name="", sorting="", collapsed=False, channels=()):
    return MMSidebarCategory(
        id=cid,
        type=ctype,
        display_name=name,
        muted=False,
        channel_ids=tuple(channels),
        team_id=team,
        sorting=sorting,
        collapsed=collapsed,
    )


def _arranged_client() -> _FakeClient:
    return _FakeClient(
        teams=[
            MMTeam(id="t1", name="a", display_name="A"),
            MMTeam(id="t2", name="b", display_name="B"),
            MMTeam(id="t3", name="c", display_name="C"),
        ],
        categories={
            "t1": [
                _category("cust", "custom", "t1", name="Werk", sorting="manual", channels="ba"),
                _category("fav", "favorites", "t1", sorting="recent", collapsed=True),
                _category("dms", "direct_messages", "t1", channels=["dm"]),
                _category("chan", "channels", "t1", sorting="alpha"),
            ],
            "t2": [
                _category("mng", "managed", "t2", name="Beheerd"),
                _category("odd", "", "t2", sorting="sideways"),
            ],
        },
        team_order=["t2", "gone", "t1"],
    )


@pytest.mark.asyncio
async def test_get_sidebar_groups_the_categories_per_team() -> None:
    # Asked as the Mattermost user, who is not the Waggle user.
    sidebar = await svc.get_sidebar(_arranged_client(), "waggle-user", "acc-1")

    assert sidebar.team_order == ["t2", "gone", "t1"]
    assert [t.team_id for t in sidebar.teams] == ["t1", "t2", "t3"]
    first, second, third = sidebar.teams
    assert [(c.id, c.kind, c.sorting, c.collapsed) for c in first.categories] == [
        ("cust", "custom", "manual", False),
        ("fav", "favorites", "recent", True),
        ("chan", "channels", "alpha", False),
    ]
    assert first.categories[0].display_name == "Werk"
    assert first.categories[0].channel_ids == ["b", "a"]
    assert [(c.id, c.kind, c.display_name, c.sorting) for c in second.categories] == [
        ("mng", "custom", "Beheerd", "alpha"),
        ("odd", "custom", "", "alpha"),
    ]
    assert third.categories == []


@pytest.mark.asyncio
async def test_get_sidebar_twice_costs_no_mattermost_request() -> None:
    client = _arranged_client()
    client.team_order = []  # an order never set is an answer too
    first = await svc.get_sidebar(client, "waggle-user", "acc-1")
    before = dict(client.calls)
    assert before == {
        "verify_token": 1,
        "list_my_teams": 1,
        "list_sidebar_categories": 3,
        "get_team_order": 1,
    }
    assert await svc.get_sidebar(client, "waggle-user", "acc-1") == first
    assert client.calls == before


@pytest.mark.asyncio
async def test_get_sidebar_after_the_postvak_costs_one_request() -> None:
    client = _arranged_client()
    await svc.get_postvak_context(client, "me", "acc-1", my_id="me")
    assert "get_team_order" not in client.calls
    before = dict(client.calls)

    await svc.get_sidebar(client, "me", "acc-1")
    assert client.calls == {**before, "get_team_order": 1}


@pytest.mark.asyncio
async def test_get_sidebar_fetches_both_halves_at_the_same_time() -> None:
    client = _arranged_client()
    order_started, teams_started = asyncio.Event(), asyncio.Event()

    async def get_team_order(user_id):
        order_started.set()
        await teams_started.wait()
        return []

    async def list_my_teams():
        teams_started.set()
        await order_started.wait()
        return client.teams

    client.get_team_order = get_team_order
    client.list_my_teams = list_my_teams
    async with asyncio.timeout(5):
        await svc.get_sidebar(client, "me", "acc-1")


@pytest.mark.asyncio
async def test_invalidate_drops_the_team_order() -> None:
    client = _arranged_client()
    await svc.get_sidebar(client, "me", "acc-1")
    svc.invalidate("me")

    client.team_order = ["t1"]
    assert (await svc.get_sidebar(client, "me", "acc-1")).team_order == ["t1"]
    assert client.calls["get_team_order"] == 2


# --- people fan-out ---------------------------------------------------------


def _person(uid, username, display="", lpu=0) -> MMUserAutocomplete:
    return MMUserAutocomplete(
        id=uid, username=username, display_name=display or username, last_picture_update=lpu
    )


@pytest.mark.asyncio
async def test_get_people_fans_out_dedupes_and_validates_teams() -> None:
    client = _FakeClient(
        teams=[
            MMTeam(id="t1", name="a", display_name="A"),
            MMTeam(id="t2", name="b", display_name="B"),
        ],
        people={
            "t1": [_person("u1", "sam"), _person("u2", "noor")],
            "t2": [_person("u2", "noor"), _person("u3", "alex")],  # u2 dup
        },
    )
    # An unknown team id ("t9") is dropped; only the caller's own teams fan out.
    people = await svc.get_people(client, "sa", ["t1", "t2", "t9"])
    ids = [p.mm_user_id for p in people]
    assert ids == ["u1", "u2", "u3"]  # deduped, insertion order
    assert all(p.kind == "person" for p in people)
    assert client.calls["search_people"] == 2  # only t1, t2


@pytest.mark.asyncio
async def test_get_people_defaults_to_first_teams_when_none_given() -> None:
    client = _FakeClient(
        teams=[MMTeam(id="t1", name="a", display_name="A")],
        people={"t1": [_person("u1", "sam", display="Sam Vega", lpu=7)]},
    )
    people = await svc.get_people(client, "sa", [])
    assert len(people) == 1
    assert (people[0].display_name, people[0].avatar_version, people[0].username) == (
        "Sam Vega",
        7,
        "sam",
    )


@pytest.mark.asyncio
async def test_get_people_no_teams_returns_empty() -> None:
    client = _FakeClient(teams=[], people={})
    assert await svc.get_people(client, "sa", []) == []
    assert "search_people" not in client.calls


# --- resolve_target: submit-time validation + DM resolution -----------------

_CID = "c" * 26
_UID = "u" * 26


@pytest.mark.asyncio
async def test_resolve_target_channel_found() -> None:
    client = _FakeClient(
        me="me",
        teams=[MMTeam(id="t1", name="dev", display_name="Dev")],
        channels=[_chan(_CID, "O", display="Chan", team="t1")],
    )
    rt = await svc.resolve_target(client, "me", "acc", channel_id=_CID, dm_user_id=None)
    assert (rt.channel_id, rt.channel_type, rt.team_display_name) == (_CID, "O", "Dev")


@pytest.mark.asyncio
async def test_resolve_target_channel_invalid_format() -> None:
    with pytest.raises(svc.TargetValidationError):
        await svc.resolve_target(_FakeClient(), "me", "acc", channel_id="short", dm_user_id=None)


@pytest.mark.asyncio
async def test_resolve_target_channel_not_in_list_refreshes_then_rejects() -> None:
    client = _FakeClient(me="me", channels=[])  # target absent even after refresh
    with pytest.raises(svc.TargetValidationError):
        await svc.resolve_target(client, "me", "acc", channel_id=_CID, dm_user_id=None)
    assert client.calls["list_my_channels"] == 2  # refreshed once before rejecting


@pytest.mark.asyncio
async def test_resolve_target_dm_shares_team_resolves_channel() -> None:
    client = _FakeClient(
        me="me",
        teams=[MMTeam(id="t1", name="dev", display_name="Dev")],
        members_of={"t1": {_UID}},
        user_shorts={
            _UID: MMUserShort(
                id=_UID, username="noor", display_name="Noor B", last_picture_update=5
            )
        },
    )
    rt = await svc.resolve_target(client, "me", "acc", channel_id=None, dm_user_id=_UID)
    assert (rt.channel_type, rt.channel_display_name) == ("D", "Noor B")
    assert rt.channel_id == f"dm-{_UID}"
    assert rt.team_display_name is None


@pytest.mark.asyncio
async def test_resolve_target_dm_no_shared_team_rejects() -> None:
    client = _FakeClient(
        me="me", teams=[MMTeam(id="t1", name="dev", display_name="Dev")], members_of={}
    )
    with pytest.raises(svc.TargetValidationError):
        await svc.resolve_target(client, "me", "acc", channel_id=None, dm_user_id=_UID)


@pytest.mark.asyncio
async def test_resolve_target_dm_invalid_format() -> None:
    with pytest.raises(svc.TargetValidationError):
        await svc.resolve_target(_FakeClient(), "me", "acc", channel_id=None, dm_user_id="short")


@pytest.mark.asyncio
async def test_resolve_target_dm_refused_in_dry_run() -> None:
    """Read-only mode forbids the DM path: resolving a person means a
    create_direct_channel write, so it rejects before touching Mattermost."""
    client = _FakeClient(
        me="me",
        teams=[MMTeam(id="t1", name="dev", display_name="Dev")],
        members_of={"t1": {_UID}},
    )
    with pytest.raises(svc.TargetValidationError):
        await svc.resolve_target(
            client, "me", "acc", channel_id=None, dm_user_id=_UID, dry_run=True
        )
    assert client.calls == {}  # no MM read or write happened


@pytest.mark.asyncio
async def test_resolve_target_channel_resolves_in_dry_run() -> None:
    """A channel target is read-only, so dry_run leaves it fully resolvable."""
    client = _FakeClient(
        me="me",
        teams=[MMTeam(id="t1", name="dev", display_name="Dev")],
        channels=[_chan(_CID, "O", display="Chan", team="t1")],
    )
    rt = await svc.resolve_target(
        client, "me", "acc", channel_id=_CID, dm_user_id=None, dry_run=True
    )
    assert rt.channel_id == _CID
