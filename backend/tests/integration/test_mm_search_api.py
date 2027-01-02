"""Integration tests for searching Mattermost, POST /api/mm/search.

The query string Mattermost receives is the contract here, so most tests assert
on the recorded call. The same record holds the call budget, and the promise
that searching writes nothing in Mattermost.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.exc import OperationalError
from structlog.testing import CapturingLogger

from waggle.api import mm_search
from waggle.config import get_settings
from waggle.crypto import encrypt_token
from waggle.integrations import mattermost as mm_module
from waggle.integrations.mattermost import (
    MattermostError,
    MattermostTokenInvalidError,
    MMChannelBrief,
    MMChannelMembership,
    MMTeam,
    MMUser,
    MMUserAutocomplete,
)
from waggle.mm_errors import RECONNECT_REQUIRED_DETAIL
from waggle.models import AuditEvent, Card, ConnectedAccount, User
from waggle.models.base import utcnow
from waggle.models.card import CardTrack
from waggle.services import mm_targets_service
from waggle.word_forms import variants


@pytest.fixture(autouse=True)
def _fresh_process_state(user_id):
    mm_search.reset_search_health()
    mm_targets_service.invalidate(user_id)
    yield
    mm_search.reset_search_health()
    mm_targets_service.invalidate(user_id)


def _id(prefix: str) -> str:
    return (prefix + "0" * 26)[:26]


ME = _id("me")
NOOR = _id("noor")
SAM = _id("sam")
ODDNAME = _id("oddname")
REMOTE = _id("remote")
GHOST = _id("ghost")
TEAM = _id("team")
C_OPEN = _id("copen")
C_DM = _id("cdm")
C_GROUP = _id("cgrp")
C_ARCHIVED = _id("carch")
C_FOREIGN = _id("cforeign")
P1 = _id("p1")
P2 = _id("p2")
P3 = _id("p3")

READS = {
    "verify_token",
    "list_my_channel_memberships",
    "search_posts",
    "list_my_channels",
    "list_my_teams",
    "get_channel",
    "get_users_by_ids",
    "list_channel_members",
}


def _ms(*args: int) -> int:
    return int(datetime(*args, tzinfo=UTC).timestamp() * 1000)  # type: ignore[misc]


def _post(pid: str, create_at: int, channel_id: str = C_OPEN, **extra: Any) -> dict[str, Any]:
    return {
        "id": pid,
        "channel_id": channel_id,
        "user_id": SAM,
        "message": f"bericht {pid[:3]}",
        "create_at": create_at,
        "delete_at": 0,
        "root_id": "",
        "metadata": {},
        **extra,
    }


def _page(*posts: dict[str, Any]) -> dict[str, Any]:
    newest_first = sorted(posts, key=lambda p: -p["create_at"])
    return {"order": [p["id"] for p in newest_first], "posts": {p["id"]: p for p in posts}}


def _many(count: int, create_at: int) -> list[dict[str, Any]]:
    return [_post(_id(f"m{i:03d}"), create_at + i) for i in range(count)]


async def _seed_account(session, owner_id, base_url="https://mm.example/api/v4"):
    account = ConnectedAccount(
        user_id=owner_id,
        provider="mattermost",
        base_url=base_url,
        token_encrypted=encrypt_token(
            "valid-mm-token", get_settings().secret_key.get_secret_value()
        ),
        meta={"user_id": ME},
        status="ok",
    )
    session.add(account)
    await session.commit()
    return account


async def _seed_user(session, name: str) -> User:
    other = User(oidc_sub=f"kc-{name}", email=f"{name}@example.com")
    session.add(other)
    await session.commit()
    return other


@pytest.fixture
async def account(session, user_id) -> ConnectedAccount:
    return await _seed_account(session, user_id)


class FakeMM:
    """Records every Mattermost call, and refuses every one not expected here."""

    def __init__(self, monkeypatch) -> None:
        self.calls: list[tuple[str, tuple[Any, ...], dict[str, Any]]] = []
        # Answers in turn, and the last one repeats. An exception is raised.
        self.answers: list[Any] = [_page(_post(P1, 1_000), _post(P2, 2_000), _post(P3, 3_000))]
        # When set, answers by what is asked and how, not in turn.
        self.respond: Callable[[str, dict[str, Any]], Any] | None = None
        self.member_of = [C_OPEN, C_DM, C_GROUP, C_ARCHIVED]
        self.channels = [
            MMChannelBrief(
                id=C_OPEN, type="O", display_name="Ontwikkeling", name="ontw", team_id=TEAM
            ),
            MMChannelBrief(id=C_DM, type="D", display_name="", name=f"{NOOR}__{ME}", team_id=""),
            MMChannelBrief(id=C_GROUP, type="G", display_name="", name="a1b2c3", team_id=""),
        ]
        self.archived_channels = [
            MMChannelBrief(
                id=C_ARCHIVED,
                type="O",
                display_name="Oud project",
                name="oud-project",
                team_id=TEAM,
                delete_at=1_798_014_665_122,
            )
        ]
        self.my_username = "ik"
        self.users: dict[str, dict[str, Any]] = {
            ME: {"id": ME, "username": "ik"},
            NOOR: {"id": NOOR, "username": "noor.de-wit", "first_name": "Noor"},
            SAM: {"id": SAM, "username": "sam", "first_name": "Sam", "last_name": "Özdemir"},
            ODDNAME: {"id": ODDNAME, "username": "sam in:geheim"},
            # Someone from a connected server, in a shared channel.
            REMOTE: {"id": REMOTE, "username": "alex:partner"},
        }
        self.members = [
            MMUserAutocomplete(id=ME, username="ik", display_name="Ik"),
            MMUserAutocomplete(id=SAM, username="sam", display_name="Sam Özdemir"),
        ]
        self.errors: dict[str, Exception] = {}

        async def verify_token():
            return MMUser(id=ME, username=self.my_username, display_name="Ik")

        async def list_my_channel_memberships():
            return [
                MMChannelMembership(
                    channel_id=cid,
                    msg_count=0,
                    msg_count_root=0,
                    mention_count=0,
                    mention_count_root=0,
                    last_viewed_at_ms=0,
                    muted=False,
                )
                for cid in self.member_of
            ]

        async def search_posts(terms, **kwargs):
            if self.respond is not None:
                return self.respond(terms, kwargs)
            answer = self.answers.pop(0) if len(self.answers) > 1 else self.answers[0]
            if isinstance(answer, Exception):
                raise answer
            return answer

        async def list_my_channels(include_deleted=False):
            return [*self.channels, *(self.archived_channels if include_deleted else [])]

        async def list_my_teams(ttl=300.0):
            return [MMTeam(id=TEAM, name="digitaal", display_name="Digitale Overheid")]

        async def get_channel(channel_id, ttl=3600.0):
            raise httpx.HTTPStatusError(
                "forbidden",
                request=httpx.Request("GET", "https://mm.example"),
                response=httpx.Response(403),
            )

        async def get_users_by_ids(user_ids):
            return {uid: self.users[uid] for uid in user_ids if uid in self.users}

        async def list_channel_members(channel_id, limit=60):
            return self.members

        answered = {
            "verify_token": verify_token,
            "list_my_channel_memberships": list_my_channel_memberships,
            "search_posts": search_posts,
            "list_my_channels": list_my_channels,
            "list_my_teams": list_my_teams,
            "get_channel": get_channel,
            "get_users_by_ids": get_users_by_ids,
            "list_channel_members": list_channel_members,
        }
        for name, fn in answered.items():
            monkeypatch.setattr(mm_module.MattermostClient, name, self._recorded(name, fn))

        def no_http(_self, timeout=30.0):
            raise AssertionError("an unrecorded Mattermost call")

        monkeypatch.setattr(mm_module.MattermostClient, "_client", no_http)

    def _recorded(self, name: str, fn):
        async def inner(_self, *args, **kwargs):
            self.calls.append((name, args, kwargs))
            if name in self.errors:
                raise self.errors[name]
            return await fn(*args, **kwargs)

        return inner

    def names(self) -> list[str]:
        return [name for name, _, _ in self.calls]

    @property
    def queries(self) -> list[str]:
        return [args[0] for name, args, _ in self.calls if name == "search_posts"]

    @property
    def options(self) -> list[dict[str, Any]]:
        return [kwargs for name, _, kwargs in self.calls if name == "search_posts"]


@pytest.fixture
def mm(monkeypatch) -> FakeMM:
    return FakeMM(monkeypatch)


@pytest.fixture
def search(logged_in_client, account):
    """A search for the words as typed. "Other word forms" has the rest."""

    async def post(**body: Any) -> httpx.Response:
        payload = {"account_id": str(account.id), "terms": "overleg", "exact_words": True, **body}
        return await logged_in_client.post("/api/mm/search", json=payload)

    return post


@pytest.fixture
def widened(logged_in_client, account):
    """A search as the page sends it unless told otherwise: other forms too."""

    async def post(**body: Any) -> httpx.Response:
        payload = {"account_id": str(account.id), **body}
        return await logged_in_client.post("/api/mm/search", json=payload)

    return post


def _ok(r: httpx.Response) -> dict[str, Any]:
    assert r.status_code == 200, r.text
    return r.json()


def _ids(body: dict[str, Any]) -> list[str]:
    return [h["message"]["post_id"] for h in body["hits"]]


# ---------------------------------------------------------------------------
# The answer
# ---------------------------------------------------------------------------


async def test_a_search_answers_the_hits_newest_first_within_its_call_budget(search, mm):
    body = _ok(await search())

    assert _ids(body) == [P3, P2, P1]
    hit = body["hits"][0]
    assert hit["channel_id"] == C_OPEN
    assert hit["card"] is None
    assert hit["message"]["author_display_name"] == "Sam Özdemir"
    assert hit["message"]["message"] == "bericht p30"
    assert body["channels"] == {
        C_OPEN: {
            "channel_id": C_OPEN,
            "channel_type": "O",
            "display_name": "Ontwikkeling",
            "participant_ids": [],
            "team_id": TEAM,
            "team_display_name": "Digitale Overheid",
            "team_name": "digitaal",
            "archived": False,
        }
    }
    assert body["older_cursor"] is None
    assert body["search_unavailable"] is False
    assert body["skipped_rest_of_day"] is False
    assert body["current_user"]["user_id"] == ME
    assert body["current_user"]["username"] == "ik"
    # The budget: six calls, however many hits there are.
    assert mm.names() == [
        "verify_token",
        "list_my_channel_memberships",
        "search_posts",
        "list_my_channels",
        "list_my_teams",
        "get_users_by_ids",
    ]


async def test_searching_only_reads(search, mm):
    mm.archived_channels = []
    channels = (C_OPEN, C_DM, C_GROUP, C_ARCHIVED)
    mm.answers = [_page(*(_post(_id(f"m{i}"), 1_000, cid) for i, cid in enumerate(channels)))]

    _ok(await search(from_user_ids=[SAM], channel_ids=[C_OPEN]))

    assert set(mm.names()) == READS


async def test_a_hit_in_a_channel_you_are_not_in_or_deleted_is_dropped(search, mm):
    mm.answers = [
        _page(
            _post(P1, 1_000),
            _post(P2, 2_000, C_FOREIGN),
            _post(P3, 3_000, delete_at=4_000),
        )
    ]

    body = _ok(await search())

    assert _ids(body) == [P1]
    assert set(body["channels"]) == {C_OPEN}


async def test_posts_of_the_same_moment_keep_mattermosts_order(search, mm):
    mm.answers = [_page(_post(P2, 1_000), _post(P3, 1_000), _post(P1, 1_000))]

    assert _ids(_ok(await search())) == [P2, P3, P1]


async def test_each_kind_of_channel_has_its_own_name(search, mm):
    mm.archived_channels = []
    mm.answers = [
        _page(_post(P1, 1_000, C_DM), _post(P2, 2_000, C_GROUP), _post(P3, 3_000, C_ARCHIVED))
    ]

    channels = _ok(await search())["channels"]

    dm = channels[C_DM]
    assert (dm["channel_type"], dm["display_name"]) == ("D", "Noor")
    assert dm["participant_ids"] == [NOOR]
    assert dm["team_id"] is None
    group = channels[C_GROUP]
    assert (group["channel_type"], group["display_name"]) == ("G", "Sam Özdemir")
    assert group["participant_ids"] == [SAM]
    assert channels[C_ARCHIVED] == {
        "channel_id": C_ARCHIVED,
        "channel_type": "O",
        "display_name": "",
        "participant_ids": [],
        "team_id": None,
        "team_display_name": None,
        "team_name": None,
        "archived": False,
    }


async def test_a_hit_in_an_archived_channel_says_the_channel_is_archived(search, mm):
    mm.answers = [_page(_post(P1, 1_000, C_OPEN), _post(P2, 2_000, C_ARCHIVED))]

    channels = _ok(await search())["channels"]

    assert channels[C_ARCHIVED]["display_name"] == "Oud project"
    assert channels[C_ARCHIVED]["archived"] is True
    assert channels[C_OPEN]["archived"] is False


async def test_every_archived_channel_is_named_however_many_there_are(search, mm):
    archived = [_id(f"a{i}") for i in range(8)]
    mm.member_of = archived
    mm.archived_channels = [
        MMChannelBrief(
            id=cid, type="O", display_name=f"Oud {i}", name=f"oud-{i}", team_id=TEAM, delete_at=1
        )
        for i, cid in enumerate(archived)
    ]
    mm.answers = [_page(*(_post(_id(f"m{i}"), 9_000 - i, cid) for i, cid in enumerate(archived)))]

    channels = _ok(await search())["channels"]

    assert [(channels[cid]["display_name"], channels[cid]["archived"]) for cid in archived] == [
        (f"Oud {i}", True) for i in range(8)
    ]
    assert "get_channel" not in mm.names()


@pytest.mark.parametrize("include_archived", [True, False])
async def test_the_channel_listing_follows_the_archive_choice(search, mm, include_archived):
    _ok(await search(include_archived=include_archived))

    assert [kwargs for name, _, kwargs in mm.calls if name == "list_my_channels"] == [
        {"include_deleted": include_archived}
    ]


async def test_conversations_without_a_usable_name_get_a_general_one(search, mm):
    mm.channels = [
        MMChannelBrief(id=C_DM, type="D", display_name="", name="kapot", team_id=""),
        MMChannelBrief(id=C_GROUP, type="G", display_name="", name="a1b2c3", team_id=""),
    ]
    mm.members = []
    mm.answers = [_page(_post(P1, 1_000, C_DM), _post(P2, 2_000, C_GROUP))]

    channels = _ok(await search())["channels"]

    assert channels[C_DM]["display_name"] == "Direct bericht"
    assert channels[C_DM]["participant_ids"] == []
    assert channels[C_GROUP]["display_name"] == "Groepsgesprek"
    assert channels[C_GROUP]["participant_ids"] == []


async def test_only_the_five_newest_group_conversations_are_looked_up(search, mm):
    groups = [_id(f"g{i}") for i in range(7)]
    mm.member_of = groups
    mm.channels = [
        MMChannelBrief(
            id=cid,
            type="G",
            display_name="ik, sam" if cid == groups[5] else "",
            name="hash",
            team_id="",
        )
        for cid in groups
    ]
    # groups[0] holds the newest hit.
    mm.answers = [_page(*(_post(_id(f"m{i}"), 9_000 - i, cid) for i, cid in enumerate(groups)))]

    channels = _ok(await search())["channels"]

    looked_up = [args[0] for name, args, _ in mm.calls if name == "list_channel_members"]
    assert looked_up == groups[:5]
    assert [channels[cid]["display_name"] for cid in groups] == [
        *["Sam Özdemir"] * 5,
        "ik, sam",
        "Groepsgesprek",
    ]


async def test_at_most_five_unlisted_channels_are_fetched_one_by_one(search, mm):
    unlisted = [_id(f"u{i}") for i in range(8)]
    mm.member_of = unlisted
    mm.answers = [_page(*(_post(_id(f"m{i}"), 9_000 - i, cid) for i, cid in enumerate(unlisted)))]

    body = _ok(await search())

    assert mm.names().count("get_channel") == 5
    assert set(body["channels"]) == set(unlisted)


@pytest.mark.parametrize("lookup", ["list_my_channels", "list_my_teams", "list_channel_members"])
async def test_a_failing_channel_lookup_keeps_the_hits(search, mm, monkeypatch, lookup):
    mm.answers = [_page(_post(P1, 1_000), _post(P2, 2_000, C_GROUP))]
    mm.errors[lookup] = RuntimeError("token=geheim")
    cap = CapturingLogger()
    monkeypatch.setattr(mm_search, "log", cap)

    body = _ok(await search())

    assert _ids(body) == [P2, P1]
    assert set(body["channels"]) == {C_OPEN, C_GROUP}
    assert [(c.method_name, c.args, c.kwargs) for c in cap.calls] == [
        ("warning", ("mm_search_channels_failed",), {"error": "RuntimeError"})
    ]


async def test_a_hit_carries_the_card_the_caller_already_has(search, session, user_id, account, mm):
    stranger = await _seed_user(session, "stranger")
    strangers_account = await _seed_account(session, stranger.id)
    second_account = await _seed_account(session, user_id, "https://ander.example/api/v4")
    todo, reading, done, theirs, elsewhere = (_id(f"c{n}") for n in "abcde")

    def card(post_id: str, **extra: Any) -> Card:
        return Card(
            **{
                "user_id": user_id,
                "account_id": account.id,
                "source": "mattermost",
                "source_id": post_id,
                **extra,
            }
        )

    todo_card = card(todo)
    reading_card = card(reading, track=CardTrack.READING_LIST)
    done_card = card(done, completed_at=utcnow())
    session.add_all(
        [
            todo_card,
            reading_card,
            done_card,
            card(theirs, user_id=stranger.id, account_id=strangers_account.id),
            card(elsewhere, account_id=second_account.id),
        ]
    )
    await session.commit()
    posts = [
        _post(pid, 1_000 + i) for i, pid in enumerate((todo, reading, done, theirs, elsewhere))
    ]
    mm.answers = [_page(*posts)]

    body = _ok(await search())

    assert {h["message"]["post_id"]: h["card"] for h in body["hits"]} == {
        todo: {"id": str(todo_card.id), "track": "todo", "completed": False},
        reading: {"id": str(reading_card.id), "track": "reading_list", "completed": False},
        done: {"id": str(done_card.id), "track": "todo", "completed": True},
        theirs: None,
        elsewhere: None,
    }


# ---------------------------------------------------------------------------
# What Mattermost is asked
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("body", "query"),
    [
        ({"terms": '  "café overleg" -don\'t über* '}, '"café overleg" -don\'t über*'),
        ({"terms": "", "from_user_ids": [NOOR]}, "from:noor.de-wit"),
        ({"terms": "", "only_mine": True}, "from:ik"),
        ({"from_user_ids": [REMOTE]}, "overleg from:alex:partner"),
        ({"terms": " ", "channel_ids": [C_OPEN]}, f"in:{C_OPEN}"),
        ({"terms": "", "date_from": "2025-03-01"}, "after:2025-02-28"),
        ({"terms": "", "date_from": "2024-03-01"}, "after:2024-02-29"),
        ({"terms": "", "date_from": "2025-01-01"}, "after:2024-12-31"),
        ({"terms": "", "date_to": "2025-04-30"}, "before:2025-05-01"),
        ({"terms": "", "date_to": "2024-12-31"}, "before:2025-01-01"),
        (
            {"terms": "", "date_from": "2025-05-05", "date_to": "2025-05-05"},
            "after:2025-05-04 before:2025-05-06",
        ),
        ({"terms": "", "date_from": "1970-01-01"}, "after:1969-12-31"),
        ({"terms": "", "date_to": "2999-12-31"}, "before:3000-01-01"),
        ({"from_user_ids": [ME, SAM, ME], "only_mine": True}, "overleg from:ik from:sam"),
        (
            {
                "from_user_ids": [NOOR, SAM],
                "channel_ids": [C_DM, C_OPEN, C_DM],
                "date_from": "2025-01-10",
                "date_to": "2025-01-31",
            },
            f"overleg from:noor.de-wit from:sam in:{C_DM} in:{C_OPEN} "
            + "after:2025-01-09 before:2025-02-01",
        ),
    ],
)
async def test_the_filters_become_mattermosts_own_modifiers(search, mm, body, query):
    _ok(await search(**body))

    assert mm.queries == [query]


@pytest.mark.parametrize(
    ("terms", "kept"),
    [
        ("overleg in:", "overleg"),
        ("overleg -from:", "overleg"),
        ("overleg  IN:  From:", "overleg"),
        ("on:", ""),
        # A value, or a colon that ends no flag, stays as typed.
        ("overleg in:@noor", "overleg in:@noor"),
        ("let op:", "let op:"),
        ("in: overleg", "in: overleg"),
    ],
)
async def test_a_flag_typed_without_a_value_cannot_swallow_a_filter(search, mm, terms, kept):
    """Mattermost hands such a flag the next word, which would be our filter."""
    _ok(await search(terms=terms, from_user_ids=[SAM]))

    assert mm.queries == [f"{kept} from:sam".strip()]


_JANUARY = {"date_from": "2025-01-01", "date_to": "2025-01-31"}
_IN_JANUARY = "after:2024-12-31 before:2025-02-01"


@pytest.mark.parametrize(
    ("terms", "chosen", "query"),
    [
        ("overleg on:2025-06-03", _JANUARY, f"overleg {_IN_JANUARY}"),
        ("ON: 2025-06-03 overleg", {"date_from": "2025-01-01"}, "overleg after:2024-12-31"),
        ("a on:2025-06-03 b", {"date_to": "2025-01-31"}, "a b before:2025-02-01"),
        ("on:2025-06-03", _JANUARY, _IN_JANUARY),
        ("overleg in:oud-project", {"channel_ids": [C_OPEN]}, f"overleg in:{C_OPEN}"),
        ("in:a channel:b In:@noor overleg", {"channel_ids": [C_OPEN]}, f"overleg in:{C_OPEN}"),
        ("overleg from:noor", {"from_user_ids": [SAM]}, "overleg from:sam"),
        ("From: noor overleg", {"only_mine": True}, "overleg from:ik"),
        ('overleg from:"noor de wit" nu', {"only_mine": True}, "overleg nu from:ik"),
        ('from:noor"goed idee"', {"only_mine": True}, '"goed idee" from:ik'),
        ('overleg from:noor-"goed idee"', {"only_mine": True}, 'overleg -"goed idee" from:ik'),
        ('from: -"goed idee" overleg', {"only_mine": True}, "overleg from:ik"),
        ("overleg on:2025-06-03 in:", _JANUARY, f"overleg {_IN_JANUARY}"),
        ("overleg in: on:2025-06-03", {"channel_ids": [C_OPEN]}, f"overleg in:{C_OPEN}"),
        # A phrase, a negated one, and a day that ours outdoes stay.
        ('"kom on:2025-06-03 langs"', _JANUARY, f'"kom on:2025-06-03 langs" {_IN_JANUARY}'),
        ("a -on:2025-01-03", _JANUARY, f"a -on:2025-01-03 {_IN_JANUARY}"),
        ("a -in:random", {"channel_ids": [C_OPEN]}, f"a -in:random in:{C_OPEN}"),
        ("a -from:noor", {"from_user_ids": [SAM]}, "a -from:noor from:sam"),
        ("a before:2025-01-09", _JANUARY, f"a before:2025-01-09 {_IN_JANUARY}"),
        # A filter of another kind leaves them alone.
        (
            "a on:2025-06-03 in:random",
            {"from_user_ids": [SAM]},
            "a on:2025-06-03 in:random from:sam",
        ),
        ("a from:noor", _JANUARY, f"a from:noor {_IN_JANUARY}"),
        ("login:x a", {"channel_ids": [C_OPEN]}, f"login:x a in:{C_OPEN}"),
    ],
)
async def test_a_chosen_filter_replaces_a_typed_modifier_of_its_kind(
    search, mm, terms, chosen, query
):
    """`on:` would void the period, and `in:` and `from:` would add to ours."""
    _ok(await search(terms=terms, **chosen))

    assert mm.queries == [query]


async def test_without_a_filter_the_terms_go_as_typed(search, mm):
    _ok(await search(terms="overleg in:"))

    assert mm.queries == ["overleg in:"]


@pytest.mark.parametrize(
    ("terms", "query"),
    [
        ("overleg in:ontw", f"overleg in:{C_OPEN}"),
        ("overleg IN:Ontw", f"overleg in:{C_OPEN}"),
        ("channel:ontw overleg", f"in:{C_OPEN} overleg"),
        ("overleg -in:ontw", f"overleg -in:{C_OPEN}"),
        ("overleg in: ontw", f"overleg in:{C_OPEN}"),
        ('in:ontw "in:ontw"', f'in:{C_OPEN} "in:ontw"'),
        # Left as typed: an id, a person, a name no channel has, a phrase, a word.
        (f"overleg in:{C_OPEN}", f"overleg in:{C_OPEN}"),
        ("overleg in:@noor", "overleg in:@noor"),
        ("overleg in:bestaatniet", "overleg in:bestaatniet"),
        ('"lees in:ontw na"', '"lees in:ontw na"'),
        ("login:ontw", "login:ontw"),
        ("in:ontw.nl", "in:ontw.nl"),
    ],
)
async def test_a_channel_named_in_the_terms_becomes_its_id(search, mm, terms, query):
    """Across all teams Mattermost itself only takes an id there."""
    _ok(await search(terms=terms))

    assert mm.queries == [query]


@pytest.mark.parametrize(
    ("include_archived", "query"),
    [
        (True, f"overleg in:{C_ARCHIVED} -in:{C_ARCHIVED}"),
        (False, "overleg in:oud-project -in:oud-project"),
    ],
)
async def test_an_archived_channels_name_counts_when_archived_channels_do(
    search, mm, include_archived, query
):
    terms = "overleg in:oud-project -in:oud-project"
    _ok(await search(terms=terms, include_archived=include_archived))

    assert mm.queries == [query]


async def test_a_channel_name_two_teams_share_means_either(search, mm):
    mm.channels.append(
        MMChannelBrief(
            id=C_ARCHIVED, type="O", display_name="Ontwikkeling", name="ontw", team_id=_id("t2")
        )
    )

    _ok(await search(terms="overleg -in:ontw", from_user_ids=[SAM]))

    assert mm.queries == [f"overleg -in:{C_OPEN} -in:{C_ARCHIVED} from:sam"]


async def test_a_channel_name_that_cannot_be_looked_up_searches_nothing(search, mm):
    mm.errors["list_my_channels"] = MattermostError("list channels failed: HTTP 500")

    r = await search(terms="overleg in:ontw")

    assert r.status_code == 502
    assert mm.queries == []


async def test_the_zone_and_the_archive_choice_reach_mattermost(search, mm):
    _ok(await search())
    _ok(await search(time_zone_offset=-18000, include_archived=False))

    assert mm.options == [
        {"time_zone_offset": 0, "include_deleted_channels": True},
        {"time_zone_offset": -18000, "include_deleted_channels": False},
    ]


@pytest.mark.parametrize(("count", "more"), [(99, False), (100, True), (140, True)])
async def test_a_full_answer_may_have_more(search, mm, count, more):
    mm.answers = [_page(*_many(count, 1_000))]

    assert (_ok(await search())["older_cursor"] is not None) is more


async def test_the_cap_is_counted_before_anything_is_dropped(search, mm):
    mm.answers = [_page(*_many(99, 1_000), _post(P1, 5_000, C_FOREIGN))]

    body = _ok(await search())

    assert len(body["hits"]) == 99
    assert body["older_cursor"] is not None


async def test_the_cursor_is_the_oldest_post_answered_dropped_or_not(search, mm):
    oldest = _ms(2025, 5, 10, 12) + 7
    mm.answers = [_page(*_many(99, oldest + 1), _post(P1, oldest, C_FOREIGN))]

    body = _ok(await search())

    assert P1 not in _ids(body)
    assert body["older_cursor"] == "2025-05-10T12:00:00.007000Z"


async def test_the_cursor_is_a_working_older_than(search, mm):
    """Handed back, it leaves out exactly what the first answer held."""
    start = _ms(2025, 5, 10, 12) + 7
    first = _many(100, start)
    mm.answers = [_page(*first)]
    cursor = _ok(await search())["older_cursor"]
    mm.answers = [_page(*first, _post(P1, start - 1))]

    body = _ok(await search(older_than=cursor))

    assert _ids(body) == [P1]


# ---------------------------------------------------------------------------
# The control question
# ---------------------------------------------------------------------------

EMPTY: dict[str, Any] = {"order": [], "posts": {}}


@pytest.mark.parametrize(
    ("offset", "tomorrow"), [(0, "2025-01-01"), (3600, "2025-01-02"), (-18000, "2025-01-01")]
)
async def test_an_empty_answer_is_checked_with_a_question_that_always_matches(
    search, mm, monkeypatch, offset, tomorrow
):
    monkeypatch.setattr(mm_search, "utcnow", lambda: datetime(2024, 12, 31, 23, 30, tzinfo=UTC))
    mm.answers = [EMPTY, _page(_post(P1, 1_000))]

    body = _ok(await search(time_zone_offset=offset, include_archived=False))

    assert body["hits"] == []
    assert body["channels"] == {}
    assert body["search_unavailable"] is False
    assert body["older_cursor"] is None
    assert mm.queries == ["overleg", f"before:{tomorrow}"]
    assert mm.options[1] == {"time_zone_offset": offset, "include_deleted_channels": True}


@pytest.mark.parametrize("empty", [EMPTY, {"order": None, "posts": None}])
async def test_a_server_that_finds_nothing_at_all_is_reported_each_time(search, mm, empty):
    mm.answers = [empty]

    assert _ok(await search())["search_unavailable"] is True
    assert _ok(await search())["search_unavailable"] is True
    assert len(mm.queries) == 4


@pytest.mark.parametrize("proof", ["search", "older", "control"])
async def test_a_working_search_is_remembered_for_ten_minutes(search, mm, monkeypatch, proof):
    now = 5_000.0
    monkeypatch.setattr(mm_search, "monotonic", lambda: now)
    hit = _page(_post(P1, 1_000))
    mm.answers = [EMPTY, hit, EMPTY] if proof == "control" else [hit, EMPTY]
    _ok(await search(older_than="2025-05-10T12:00:00Z" if proof == "older" else None))
    asked = len(mm.queries)

    now += 599
    assert _ok(await search())["search_unavailable"] is False
    assert len(mm.queries) == asked + 1

    now += 1
    assert _ok(await search())["search_unavailable"] is True
    assert len(mm.queries) == asked + 3


async def test_one_working_account_says_nothing_about_another(
    logged_in_client, search, session, user_id, mm
):
    other = await _seed_account(session, user_id, "https://ander.example/api/v4")
    mm.answers = [_page(_post(P1, 1_000)), EMPTY]
    _ok(await search())

    r = await logged_in_client.post(
        "/api/mm/search", json={"account_id": str(other.id), "terms": "overleg"}
    )

    assert _ok(r)["search_unavailable"] is True


# ---------------------------------------------------------------------------
# Older hits
# ---------------------------------------------------------------------------


async def test_older_hits_stop_right_before_the_one_the_client_holds(search, mm):
    held = _ms(2025, 5, 10, 12)
    mm.answers = [
        _page(_post(P3, held + 1), _post(P2, held), _post(P1, held - 1), _post(_id("p0"), 1_000))
    ]

    body = _ok(await search(older_than="2025-05-10T12:00:00Z"))

    assert _ids(body) == [P1, _id("p0")]
    assert mm.queries == ["overleg before:2025-05-11"]
    assert body["older_cursor"] is None
    assert body["skipped_rest_of_day"] is False


async def test_the_posted_at_of_a_hit_is_a_working_older_than(search, mm):
    held = _ms(2025, 5, 10, 12) + 7
    mm.answers = [_page(_post(P2, held), _post(P1, held - 1))]
    posted_at = _ok(await search())["hits"][0]["message"]["posted_at"]

    assert _ids(_ok(await search(older_than=posted_at))) == [P1]


@pytest.mark.parametrize(
    ("older_than", "offset", "before"),
    [
        ("2024-12-31T23:30:00Z", 0, "2025-01-01"),
        ("2024-12-31T23:30:00Z", 3600, "2025-01-02"),
        ("2025-03-01T03:00:00+00:00", -18000, "2025-03-01"),
        ("2025-03-01T00:30:00+01:00", 0, "2025-03-01"),
    ],
)
async def test_the_day_of_older_than_is_the_callers_own(search, mm, older_than, offset, before):
    _ok(await search(older_than=older_than, time_zone_offset=offset))

    assert mm.queries == [f"overleg before:{before}"]


@pytest.mark.parametrize(
    ("date_to", "before"), [("2025-05-08", "2025-05-09"), ("2025-05-20", "2025-05-11")]
)
async def test_older_than_never_widens_the_chosen_period(search, mm, date_to, before):
    _ok(await search(date_to=date_to, date_from="2025-05-01", older_than="2025-05-10T12:00:00Z"))

    assert mm.queries == [f"overleg after:2025-04-30 before:{before}"]


async def test_a_full_older_answer_may_have_more(search, mm):
    mm.answers = [_page(*_many(100, 1_000))]

    body = _ok(await search(older_than="2025-05-10T12:00:00Z"))

    assert len(body["hits"]) == 100
    assert body["older_cursor"] is not None
    assert body["skipped_rest_of_day"] is False


async def test_nothing_older_is_the_end_and_asks_no_control_question(search, mm):
    mm.answers = [_page(_post(P1, _ms(2025, 5, 10, 13)))]

    body = _ok(await search(older_than="2025-05-10T12:00:00Z"))

    assert body["hits"] == []
    assert body["older_cursor"] is None
    assert body["search_unavailable"] is False
    assert body["skipped_rest_of_day"] is False
    assert len(mm.queries) == 1


@pytest.mark.parametrize(("count", "more"), [(3, False), (100, True)])
async def test_a_day_with_more_hits_than_one_answer_is_skipped(search, mm, count, more):
    mm.answers = [_page(*_many(100, _ms(2025, 5, 10, 12))), _page(*_many(count, 1_000))]

    body = _ok(await search(older_than="2025-05-10T12:00:00Z", date_to="2025-05-20"))

    assert mm.queries == ["overleg before:2025-05-11", "overleg before:2025-05-10"]
    assert len(body["hits"]) == count
    assert body["skipped_rest_of_day"] is True
    assert (body["older_cursor"] is not None) is more
    assert body["search_unavailable"] is False


async def test_a_typed_day_filter_cannot_keep_the_client_asking(search, mm):
    """`on:` makes Mattermost ignore `before:`, so both queries answer alike."""
    mm.answers = [_page(*_many(100, _ms(2025, 5, 10, 12)))]

    body = _ok(await search(terms="on:2025-05-10", older_than="2025-05-10T12:00:00Z"))

    assert body["hits"] == []
    assert body["older_cursor"] is None


# ---------------------------------------------------------------------------
# Other word forms
# ---------------------------------------------------------------------------

AS_TYPED = {"time_zone_offset": 0, "include_deleted_channels": True}
ANY_OF = {**AS_TYPED, "is_or_search": True}
HOUR = 3_600_000


def _with_forms(word: str) -> str:
    return " ".join([word, *variants(word)])


def _said(pid: str, create_at: int, message: str, channel_id: str = C_OPEN) -> dict[str, Any]:
    return _post(_id(pid), create_at, channel_id, message=message)


def _full(prefix: str, create_at: int, message: str) -> list[dict[str, Any]]:
    return [_said(f"{prefix}{i:03d}", create_at + i, message) for i in range(100)]


def _answering(exact: Any = EMPTY, **forms: Any) -> Callable[[str, dict[str, Any]], Any]:
    """The query as typed gets `exact`, the one for the forms of a word the
    answer named after that word."""

    def respond(terms: str, options: dict[str, Any]) -> Any:
        answer = forms.get(terms.split()[0], EMPTY) if options.get("is_or_search") else exact
        if isinstance(answer, Exception):
            raise answer
        return answer(terms) if callable(answer) else answer

    return respond


def _exact(body: dict[str, Any]) -> list[bool]:
    return [h["exact"] for h in body["hits"]]


def _at(moment: str) -> datetime:
    return datetime.fromisoformat(moment)


async def test_one_word_is_asked_once_with_its_forms_behind_it(widened, mm):
    mm.answers = [
        _page(
            _said("p3", 3_000, "Twee extra Vergaderingen met de leverancier."),
            _said("p2", 2_000, "De vergadering is verplaatst."),
            _said("p1", 1_000, "Alle vergaderingen vervallen, ook het vergaderingje."),
        )
    ]

    body = _ok(await widened(terms="vergadering"))

    assert mm.queries == [_with_forms("vergadering")]
    assert mm.queries[0].startswith("vergadering ")
    assert "vergaderingen" in mm.queries[0].split()
    assert mm.options == [ANY_OF]
    assert _ids(body) == [_id("p3"), _id("p2"), _id("p1")]
    assert _exact(body) == [False, True, False]
    assert body["also_found"] == ["vergaderingen", "vergaderingje"]
    assert body["older_cursor"] is None


async def test_exact_words_sends_the_search_as_typed(search, mm):
    mm.answers = [_page(_said("p1", 1_000, "Alle vergaderingen vervallen."))]

    body = _ok(await search(terms="vergadering", exact_words=True))

    assert mm.queries == ["vergadering"]
    assert mm.options == [AS_TYPED]
    assert _exact(body) == [True]
    assert body["also_found"] == []


@pytest.mark.parametrize(
    ("body", "query"),
    [
        ({"terms": '"vergadering"'}, '"vergadering"'),
        ({"terms": '"de vergadering" "van morgen"'}, '"de vergadering" "van morgen"'),
        ({"terms": "vergader*"}, "vergader*"),
        ({"terms": "vergadering #zomer"}, "vergadering #zomer"),
        ({"terms": "vergadering @sam"}, "vergadering @sam"),
        ({"terms": "vergadering woo-verzoek"}, "vergadering woo-verzoek"),
        ({"terms": 'vergadering -"zaal 3"'}, 'vergadering -"zaal 3"'),
        ({"terms": "vergadering -in:ontw"}, f"vergadering -in:{C_OPEN}"),
        ({"terms": "vergadering -from:sam"}, "vergadering -from:sam"),
        ({"terms": "in: vergadering"}, "in: vergadering"),
        # Too short or too common to have forms.
        ({"terms": "de op 3"}, "de op 3"),
        ({"terms": "", "only_mine": True}, "from:ik"),
        ({"terms": "from:sam"}, "from:sam"),
    ],
)
async def test_a_search_that_cannot_be_widened_goes_as_typed(widened, mm, body, query):
    mm.answers = [_page(_said("p1", 1_000, "Alle vergaderingen vervallen."))]

    answer = _ok(await widened(**body))

    assert mm.queries == [query]
    assert mm.options == [AS_TYPED]
    assert _exact(answer) == [True]
    assert answer["also_found"] == []


@pytest.mark.parametrize(
    ("body", "behind"),
    [
        ({"terms": "from:noor vergadering"}, " from:noor"),
        (
            {"terms": "vergadering after:2025-01-01", "from_user_ids": [SAM]},
            " after:2025-01-01 from:sam",
        ),
        ({"terms": "in:ontw Vergadering"}, f" in:{C_OPEN}"),
        ({"terms": "vergadering from:noor", "only_mine": True}, " from:ik"),
        ({"terms": "vergadering on:2025-06-03 in:", **_JANUARY}, f" {_IN_JANUARY}"),
        ({"terms": "vergadering in:"}, ""),
        ({"terms": "vergadering", "channel_ids": [C_DM, C_OPEN]}, f" in:{C_DM} in:{C_OPEN}"),
    ],
)
async def test_flags_and_filters_follow_the_forms(widened, mm, body, behind):
    """A flag restricts a query for any of its words as it does one for all."""
    _ok(await widened(**body))

    word = "Vergadering" if "Vergadering" in body["terms"] else "vergadering"
    assert mm.queries == [f"{_with_forms(word)}{behind}"]
    assert mm.options == [ANY_OF]


async def test_the_query_as_typed_leaves_out_a_flag_without_a_value_on_the_first_page_too(
    widened, mm
):
    """Mattermost reads a last flag without a value as a word the message has
    to hold, and the plan does not know that word."""
    both = _said("e", 5_000, "De notaris maakt een afspraak.")
    mm.respond = _answering(exact=_page(both), afspraak=_page(both), notaris=_page(both))

    _ok(await widened(terms="notaris afspraak ext:"))

    assert mm.queries[0] == "notaris afspraak"


async def test_several_words_are_asked_as_typed_and_each_with_its_forms(widened, mm):
    both = _said("e", 5_000, "De notaris maakt een afspraak.")
    forms = _said("f", 6_000, "Twee notarissen maken Afspraken.")
    mm.respond = _answering(
        exact=_page(both),
        afspraak=_page(_said("a", 7_000, "Afspraken genoeg."), forms, both),
        notaris=_page(forms, both, _said("n", 4_000, "De notarissen bellen terug.")),
    )

    body = _ok(await widened(terms="notaris afspraak"))

    # The longer word first: it is rarer, so its answer reaches further back.
    assert mm.queries == ["notaris afspraak", _with_forms("afspraak"), _with_forms("notaris")]
    assert mm.options == [AS_TYPED, ANY_OF, ANY_OF]
    assert _ids(body) == [_id("f"), _id("e")]
    assert _exact(body) == [False, True]
    assert body["also_found"] == ["notarissen", "afspraken"]
    assert body["older_cursor"] is None
    assert mm.names().count("get_users_by_ids") == 1


async def test_the_filters_follow_every_query(widened, mm):
    _ok(await widened(terms="notaris from:noor afspraak in:ontw", date_to="2025-01-31"))

    behind = f"from:noor in:{C_OPEN} before:2025-02-01"
    assert mm.queries == [
        f"notaris from:noor afspraak in:{C_OPEN} before:2025-02-01",
        f"{_with_forms('afspraak')} {behind}",
        f"{_with_forms('notaris')} {behind}",
    ]


@pytest.mark.parametrize(
    ("terms", "kept"),
    [
        ("vergadering -zaal", ["year", "free"]),
        ('vergadering "zaal 3"', ["three"]),
        ("vergadering 2025", ["year"]),
    ],
)
async def test_a_hit_only_the_forms_brought_has_to_pass_the_whole_search(widened, mm, terms, kept):
    mm.respond = _answering(
        vergadering=_page(
            _said("three", 4_000, "De vergaderingen zijn in zaal 3."),
            _said("room", 3_000, "De vergaderingen zijn in de zaal."),
            _said("year", 2_000, "Alle vergaderingen van 2025."),
            _said("free", 1_000, "De vergaderingen vervallen."),
        )
    )

    body = _ok(await widened(terms=terms))

    assert mm.queries == [terms, _with_forms("vergadering")]
    assert _ids(body) == [_id(pid) for pid in kept]
    assert _exact(body) == [False] * len(kept)


async def test_at_most_three_words_are_asked_with_their_forms(widened, mm):
    _ok(await widened(terms="zaal notaris tafel vergadering afspraak"))

    assert [q.split()[0] for q in mm.queries[1:]] == ["vergadering", "afspraak", "notaris"]
    assert mm.queries[0] == "zaal notaris tafel vergadering afspraak"
    assert mm.options == [AS_TYPED, ANY_OF, ANY_OF, ANY_OF]


async def test_a_dropped_hit_names_no_form(widened, mm):
    mm.answers = [
        _page(
            _said("p2", 2_000, "Het vergaderingje van gisteren.", C_FOREIGN),
            _said("p1", 1_000, "Alle vergaderingen vervallen."),
        )
    ]

    assert _ok(await widened(terms="vergadering"))["also_found"] == ["vergaderingen"]


async def test_the_cursor_is_the_newer_of_what_the_words_and_their_forms_reach(widened, mm):
    """Forms of a common word fill an answer sooner than the search as typed.
    What that one found further back waits for the next page."""
    january, february, march = _ms(2025, 1, 10), _ms(2025, 2, 10), _ms(2025, 3, 10)
    mm.respond = _answering(
        exact=_page(*_full("e", january, "De notaris maakt een afspraak.")),
        afspraak=_page(*_full("a", march, "Twee notarissen maken afspraken.")),
        notaris=_page(*_full("n", february, "Twee notarissen maken afspraken.")),
    )

    body = _ok(await widened(terms="notaris afspraak"))

    assert body["older_cursor"] == "2025-02-10T00:00:00Z"
    assert len(body["hits"]) == 200
    assert min(_at(h["message"]["posted_at"]) for h in body["hits"]) == _at(body["older_cursor"])
    assert not any(pid.startswith("e") for pid in _ids(body))


async def test_a_form_query_that_is_not_full_makes_the_forms_complete(widened, mm):
    old = _said("old", 1_000, "Twee notarissen maken afspraken.")
    mm.respond = _answering(
        exact=_page(_said("e", 2_000, "De notaris maakt een afspraak.")),
        afspraak=_page(*_full("a", _ms(2025, 3, 10), "Twee notarissen maken afspraken.")),
        notaris=_page(old),
    )

    body = _ok(await widened(terms="notaris afspraak"))

    assert body["older_cursor"] is None
    assert _ids(body)[-2:] == [_id("e"), _id("old")]
    assert len(body["hits"]) == 102


async def test_a_full_answer_of_one_word_may_have_more(widened, mm):
    mm.answers = [_page(*_full("v", _ms(2025, 5, 10, 12), "Alle vergaderingen vervallen."))]

    body = _ok(await widened(terms="vergadering"))

    assert body["older_cursor"] == "2025-05-10T12:00:00Z"
    assert len(body["hits"]) == 100


async def test_older_hits_of_one_word_are_asked_with_its_forms(widened, mm):
    held = _ms(2025, 5, 10, 12)
    mm.answers = [
        _page(
            _said("p3", held + 1, "De vergadering."),
            _said("p2", held, "De vergadering."),
            _said("p1", held - 1, "Alle vergaderingen vervallen."),
        )
    ]

    body = _ok(await widened(terms="vergadering", older_than="2025-05-10T12:00:00Z"))

    assert mm.queries == [f"{_with_forms('vergadering')} before:2025-05-11"]
    assert mm.options == [ANY_OF]
    assert _ids(body) == [_id("p1")]
    assert body["also_found"] == ["vergaderingen"]
    assert body["skipped_rest_of_day"] is False


async def test_older_hits_are_asked_of_every_query(widened, mm):
    held = _ms(2025, 5, 10, 12)
    newer = _said("new", held, "Twee notarissen maken afspraken.")
    both = _said("e", held - 1, "De notaris maakt een afspraak.")
    forms = _said("f", held - 2, "Twee notarissen maken afspraken.")
    mm.respond = _answering(
        exact=_page(both), afspraak=_page(newer, both, forms), notaris=_page(newer, both, forms)
    )

    body = _ok(
        await widened(
            terms="notaris afspraak", older_than="2025-05-10T12:00:00Z", date_to="2025-05-20"
        )
    )

    assert mm.queries == [
        "notaris afspraak before:2025-05-11",
        f"{_with_forms('afspraak')} before:2025-05-11",
        f"{_with_forms('notaris')} before:2025-05-11",
    ]
    assert _ids(body) == [_id("e"), _id("f")]
    assert _exact(body) == [True, False]
    assert body["older_cursor"] is None
    assert body["skipped_rest_of_day"] is False


async def test_a_day_one_of_the_queries_cannot_get_past_is_skipped(widened, mm):
    held = _ms(2025, 5, 10, 12)
    crowded = _page(*_full("c", held, "Afspraken, afspraken."))
    before = _said("f", _ms(2025, 5, 9, 9), "Twee notarissen maken afspraken.")
    mm.respond = _answering(
        exact=_page(_said("e", held - 1, "De notaris maakt een afspraak.")),
        afspraak=lambda terms: crowded if terms.endswith("before:2025-05-11") else _page(before),
        notaris=_page(before),
    )

    body = _ok(await widened(terms="notaris afspraak", older_than="2025-05-10T12:00:00Z"))

    # Each query at most twice.
    assert mm.queries == [
        "notaris afspraak before:2025-05-11",
        f"{_with_forms('afspraak')} before:2025-05-11",
        f"{_with_forms('afspraak')} before:2025-05-10",
        f"{_with_forms('notaris')} before:2025-05-11",
    ]
    assert _ids(body) == [_id("e"), _id("f")]
    assert body["skipped_rest_of_day"] is True
    assert body["older_cursor"] is None


async def test_a_typed_day_filter_cannot_keep_the_client_asking_for_forms(widened, mm):
    mm.answers = [_page(*_full("v", _ms(2025, 5, 10, 12), "Alle vergaderingen vervallen."))]

    body = _ok(await widened(terms="vergadering on:2025-05-10", older_than="2025-05-10T12:00:00Z"))

    assert body["hits"] == []
    assert body["older_cursor"] is None


def _mattermost_over(corpus: list[dict[str, Any]]) -> Callable[[str, dict[str, Any]], Any]:
    """Mattermost's search as far as paging needs it: whole words, all of them
    or any, `before:` a day, the newest hundred."""

    def respond(terms: str, options: dict[str, Any]) -> Any:
        pieces = terms.split()
        words = [piece for piece in pieces if ":" not in piece]
        days = [piece.partition(":")[2] for piece in pieces if piece.startswith("before:")]
        limit = _ms(*map(int, days[-1].split("-"))) if days else None
        combine = any if options.get("is_or_search") else all
        hits = [
            post
            for post in corpus
            if (limit is None or post["create_at"] < limit)
            and combine(word in post["message"].split() for word in words)
        ]
        return _page(*sorted(hits, key=lambda post: -post["create_at"])[:100])

    return respond


_KINDS = (
    "notaris afspraak",
    "afspraken gemaakt",
    "niets",
    "notarissen afspraken",
    "afspraak staat",
    "afspraken staan",
    "de notaris belt",
    "een afspraakje",
    "niets",
    "afspraken en notarissen",
    "afspraak verzet",
    "notarissen bellen",
)


@pytest.mark.parametrize(
    ("terms", "matching", "as_typed"),
    [
        ("notaris afspraak", {0, 3, 9}, {0}),
        ("notaris", {0, 3, 6, 9, 11}, {0, 6}),
        ('notaris -bellen "notarissen afspraken"', {3}, set()),
    ],
)
async def test_paging_on_neither_skips_nor_repeats_a_hit(widened, mm, terms, matching, as_typed):
    """An hour apart, so no day holds more hits than one answer."""
    corpus = [
        _said(f"k{i:04d}", _ms(2025, 1, 1) + i * HOUR, _KINDS[i % len(_KINDS)]) for i in range(1200)
    ]
    mm.respond = _mattermost_over(corpus)
    expected = [p for i, p in enumerate(corpus) if i % len(_KINDS) in matching][::-1]

    seen: list[dict[str, Any]] = []
    cursor = None
    for _ in range(20):
        body = _ok(await widened(terms=terms, older_than=cursor))
        times = [_at(h["message"]["posted_at"]) for h in body["hits"]]
        cursor = body["older_cursor"]
        assert body["skipped_rest_of_day"] is False
        if cursor is None:
            seen += body["hits"]
            break
        # Nothing older than the cursor, and each page gets somewhere.
        assert times
        assert min(times) >= _at(cursor)
        seen += body["hits"]
    else:
        pytest.fail("the cursor never ended")

    assert [h["message"]["post_id"] for h in seen] == [p["id"] for p in expected]
    typed = {p["id"] for i, p in enumerate(corpus) if i % len(_KINDS) in as_typed}
    assert {h["message"]["post_id"] for h in seen if h["exact"]} == typed


async def test_every_query_empty_asks_the_control_question_once(widened, mm, monkeypatch):
    monkeypatch.setattr(mm_search, "utcnow", lambda: datetime(2024, 12, 31, 12, tzinfo=UTC))
    mm.answers = [EMPTY, EMPTY, EMPTY, _page(_post(P1, 1_000))]

    body = _ok(await widened(terms="notaris afspraak"))

    assert body["search_unavailable"] is False
    assert mm.queries == [
        "notaris afspraak",
        _with_forms("afspraak"),
        _with_forms("notaris"),
        "before:2025-01-01",
    ]
    assert mm.options[3] == AS_TYPED


async def test_a_server_that_finds_no_form_either_is_reported(widened, mm):
    mm.answers = [EMPTY]

    assert _ok(await widened(terms="notaris afspraak"))["search_unavailable"] is True
    assert _ok(await widened(terms="vergadering"))["search_unavailable"] is True
    assert len(mm.queries) == 4 + 2


async def test_a_form_that_found_something_shows_search_works(widened, mm):
    mm.respond = _answering(notaris=_page(_said("n", 1_000, "De notarissen bellen terug.")))

    body = _ok(await widened(terms="notaris afspraak"))

    assert body["hits"] == []
    assert body["search_unavailable"] is False
    assert len(mm.queries) == 3
    mm.respond = None
    mm.answers = [EMPTY]
    assert _ok(await widened(terms="vergadering"))["search_unavailable"] is False
    assert len(mm.queries) == 4


async def test_the_dev_mock_finds_the_forms_the_page_shows(widened, dev_mm_mock):
    """The preview and the e2e suite search the dev mock's corpus."""
    from devtools.mattermost_dev import reset_dev_mock_state

    reset_dev_mock_state()
    apart = "We plannen twee extra vergaderingen met de leverancier."
    typed = "De vergadering is verplaatst naar zaal 3."

    body = _ok(await widened(terms="vergadering"))

    assert [h["message"]["message"] for h in body["hits"]] == [apart, typed]
    assert _exact(body) == [False, True]
    assert body["also_found"] == ["vergaderingen"]
    exactly = _ok(await widened(terms="vergadering", exact_words=True))
    assert [h["message"]["message"] for h in exactly["hits"]] == [typed]
    assert exactly["also_found"] == []
    several = _ok(await widened(terms="nachtegaal zingt -zachte"))
    assert [(h["message"]["message"], h["exact"]) for h in several["hits"]] == [
        ("De nachtegaal zingt hard vandaag.", True),
        ("De nachtegaal zong in november.", False),
    ]
    assert several["also_found"] == ["zong"]


@pytest.mark.parametrize("failing", ["exact", "afspraak", "notaris"])
async def test_neither_the_words_nor_their_forms_leave_through_a_failure(
    widened, mm, monkeypatch, caplog, failing
):
    said = "notaris afspraak notarissen afspraken"
    mm.respond = _answering(**{failing: httpx.ConnectError(said)})
    cap = CapturingLogger()
    monkeypatch.setattr(mm_search, "log", cap)

    r = await widened(terms="notaris afspraak")

    assert r.status_code == 502
    assert r.json()["detail"] == "Mattermost gaf een fout terug (ConnectError)."
    assert len(mm.queries) == 3
    written = f"{r.text} {cap.calls} {caplog.text}".lower()
    assert not any(word in written for word in ("notaris", "afspra"))


# ---------------------------------------------------------------------------
# Refusals and failures
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "body",
    [
        {"terms": ""},
        {"terms": " \t\n "},
        {"terms": "", "only_mine": False, "include_archived": True},
        {"terms": "x" * 201},
        {"from_user_ids": ["noor"]},
        {"from_user_ids": [SAM] * 6},
        {"channel_ids": [f"{C_OPEN} from:x"]},
        {"channel_ids": [C_OPEN] * 6},
        {"date_from": "2025-05-02", "date_to": "2025-05-01"},
        {"date_from": "0001-01-01"},
        {"date_to": "9999-12-31"},
        {"date_to": "gisteren"},
        {"time_zone_offset": 50401},
        {"time_zone_offset": -50401},
        {"older_than": "2025-05-10T12:00:00"},
        {"older_than": "0001-01-01T00:00:00Z"},
        {"account_id": "geen-uuid"},
    ],
)
async def test_a_malformed_request_is_422_and_reaches_no_server(search, mm, body):
    r = await search(**body)

    assert r.status_code == 422, r.text
    assert mm.calls == []


async def test_two_hundred_characters_count_without_the_spaces_around_them(search, mm):
    _ok(await search(terms=f"  {'é' * 200}  "))

    assert mm.queries == ["é" * 200]


async def test_a_channel_you_are_not_in_is_404_before_any_search(search, mm):
    r = await search(channel_ids=[C_OPEN, C_FOREIGN])

    assert r.status_code == 404
    assert r.json()["detail"] == "channel not found"
    assert mm.names() == ["verify_token", "list_my_channel_memberships"]


@pytest.mark.parametrize("person", [GHOST, ODDNAME])
async def test_a_person_mattermost_does_not_know_by_a_usable_name_is_404(search, mm, person):
    r = await search(from_user_ids=[SAM, person])

    assert r.status_code == 404
    assert r.json()["detail"] == "person not found"
    assert mm.queries == []


async def test_only_mine_needs_a_usable_name_of_your_own(search, mm):
    mm.my_username = ""

    r = await search(only_mine=True)

    assert r.status_code == 404
    assert mm.queries == []


async def test_someone_elses_account_is_404_without_a_mattermost_call(
    logged_in_client, session, mm
):
    stranger = await _seed_user(session, "stranger")
    theirs = await _seed_account(session, stranger.id)

    r = await logged_in_client.post(
        "/api/mm/search", json={"account_id": str(theirs.id), "terms": "overleg"}
    )

    assert r.status_code == 404
    assert mm.calls == []


@pytest.mark.parametrize(
    "call", ["verify_token", "search_posts", "list_my_channels", "get_users_by_ids"]
)
async def test_a_dead_token_asks_to_reconnect_wherever_it_shows(search, mm, call):
    mm.errors[call] = MattermostTokenInvalidError("unauthorized")

    r = await search()

    assert r.status_code == 401
    assert r.json()["detail"] == RECONNECT_REQUIRED_DETAIL


@pytest.mark.parametrize(
    ("error", "status", "detail"),
    [
        (
            MattermostError("post search failed: HTTP 429", status_code=429),
            503,
            "Mattermost krijgt nu te veel verzoeken. Probeer het over een minuut opnieuw.",
        ),
        (
            MattermostError("post search failed: HTTP 400", status_code=400),
            502,
            "Mattermost kon niet zoeken.",
        ),
        (MattermostError("post search failed"), 502, "Mattermost kon niet zoeken."),
        (httpx.ReadTimeout("overleg"), 502, "Mattermost reageerde niet op tijd."),
        (httpx.ConnectError("overleg"), 502, "Mattermost gaf een fout terug (ConnectError)."),
    ],
)
@pytest.mark.parametrize("at_the_control", [False, True])
async def test_a_failing_search_says_so_in_its_own_words(
    search, mm, error, status, detail, at_the_control
):
    mm.answers = [EMPTY, error] if at_the_control else [error]

    r = await search()

    assert r.status_code == status
    assert r.json()["detail"] == detail


def _refused(status: int) -> httpx.HTTPStatusError:
    return httpx.HTTPStatusError(
        f"HTTP {status}",
        request=httpx.Request("GET", "https://mm.example"),
        response=httpx.Response(status),
    )


TOO_MANY = "Mattermost krijgt nu te veel verzoeken. Probeer het over een minuut opnieuw."


@pytest.mark.parametrize(
    ("call", "error", "body", "status", "detail"),
    [
        ("verify_token", _refused(429), {}, 503, TOO_MANY),
        (
            "list_my_channel_memberships",
            MattermostError("list memberships failed: HTTP 429", status_code=429),
            {},
            503,
            TOO_MANY,
        ),
        (
            "list_my_channels",
            MattermostError("list channels failed: HTTP 429", status_code=429),
            {"terms": "overleg in:ontw"},
            503,
            TOO_MANY,
        ),
        ("get_users_by_ids", _refused(429), {"from_user_ids": [SAM]}, 503, TOO_MANY),
        ("get_users_by_ids", _refused(429), {}, 503, TOO_MANY),
        (
            "verify_token",
            _refused(500),
            {},
            502,
            "Mattermost gaf een fout terug (HTTPStatusError).",
        ),
    ],
)
async def test_a_rate_limit_reads_the_same_at_every_call(
    search, mm, call, error, body, status, detail
):
    mm.errors[call] = error

    r = await search(**body)

    assert r.status_code == status
    assert r.json()["detail"] == detail


async def test_a_database_failure_is_not_blamed_on_mattermost(search, mm, monkeypatch):
    async def fail(*args: Any, **kwargs: Any) -> None:
        raise OperationalError("SELECT", {}, Exception("connection lost"))

    monkeypatch.setattr(mm_search, "_cards_by_post", fail)

    # Unmapped, so the server logs it with its traceback and answers 500.
    with pytest.raises(OperationalError):
        await search()

    assert len(mm.queries) == 1


# ---------------------------------------------------------------------------
# What a search leaves behind, and how often it may run
# ---------------------------------------------------------------------------


async def test_a_search_is_not_in_the_audit_trail(search, session, mm):
    _ok(await search(terms="reorganisatie"))

    assert (await session.execute(select(AuditEvent))).scalars().all() == []


async def test_the_sixty_first_search_within_a_minute_never_reaches_mattermost(search, mm):
    mm.errors["verify_token"] = RuntimeError("weg")
    answers = [(await search()).status_code for _ in range(60)]
    mm.calls.clear()

    refused = await search()

    assert answers == [502] * 60
    assert refused.status_code == 429
    assert mm.calls == []
