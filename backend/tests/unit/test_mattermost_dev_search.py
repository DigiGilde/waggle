"""The dev mock's search, against the answers measured on a real server."""

from __future__ import annotations

import re
from collections import Counter
from datetime import UTC, datetime
from typing import Any

import pytest

from devtools.mattermost_dev import (
    _ARCHIVED_CHANNEL,
    _CHANNELS,
    _KNOWN_USERS,
    _ME,
    _PEOPLE,
    _SEARCH_CAP,
    TIMELINE_CHANNEL_ID,
    DevMockMattermostClient,
    _corpus_post_id,
    _day_start_ms,
    _parse_search,
    _search_lexemes,
    _search_term,
    _SearchTerm,
    _split_modifiers,
    reset_dev_mock_state,
)
from devtools.search_corpus import CORPUS, QUERIES, SearchCase

_BY_KEY = {m.key: m for m in CORPUS}
_COFFEE = _BY_KEY["j1"].channel
_KEY_BY_ID = {_corpus_post_id(m.key): m.key for m in CORPUS}
_NOOR = _PEOPLE[1]


@pytest.fixture(autouse=True)
def _dev_mock_state():
    reset_dev_mock_state()
    yield
    reset_dev_mock_state()


@pytest.fixture
def client() -> DevMockMattermostClient:
    return DevMockMattermostClient()


async def _keys(client: DevMockMattermostClient, terms: str, **kwargs: Any) -> list[str]:
    """Corpus keys in answer order. Any other post keeps its id."""
    page = await client.search_posts(terms, **kwargs)
    assert set(page["order"]) == set(page["posts"])
    return [_KEY_BY_ID.get(pid, pid) for pid in page["order"]]


# --- The corpus ---------------------------------------------------------------


def test_the_corpus_fits_the_mock() -> None:
    channels = {c.id: c for c in (*_CHANNELS, _ARCHIVED_CHANNEL)}
    assert len(_BY_KEY) == len(CORPUS)
    assert all(re.fullmatch(r"[a-z0-9]{26}", pid) for pid in _KEY_BY_ID)
    assert {m.channel for m in CORPUS} <= channels.keys()
    assert {m.author for m in CORPUS} == _KNOWN_USERS.keys()
    assert {channels[m.channel].team_id for m in CORPUS} == {c.team_id for c in _CHANNELS}
    assert Counter(m.channel for m in CORPUS)[_ARCHIVED_CHANNEL.id] == 5

    dm = next(c for c in _CHANNELS if c.type == "D")
    assert {m.author for m in CORPUS if m.channel == dm.id} == {_ME.id, _NOOR.id}


def test_the_corpus_dates_are_fixed_and_older_than_the_generated_history() -> None:
    times = [datetime.fromtimestamp(m.create_at / 1000, tz=UTC) for m in CORPUS]
    assert min(times) >= datetime(2025, 1, 6, tzinfo=UTC)
    assert max(times) < datetime(2025, 5, 31, tzinfo=UTC)
    assert any(t.hour == 0 and t.minute < 10 for t in times)
    archived = [m.create_at for m in CORPUS if m.channel == _ARCHIVED_CHANNEL.id]
    assert max(archived) < _ARCHIVED_CHANNEL.delete_at


def test_corpus_replies_follow_a_root_in_their_own_channel() -> None:
    replies = [m for m in CORPUS if m.reply_to]
    assert len(replies) == 6
    for reply in replies:
        root = _BY_KEY[str(reply.reply_to)]
        assert root.reply_to is None
        assert root.channel == reply.channel
        assert root.create_at < reply.create_at


async def test_corpus_roots_open_the_history_of_their_channel(client) -> None:
    for channel in (*_CHANNELS, _ARCHIVED_CHANNEL):
        roots = sorted(
            (m for m in CORPUS if m.channel == channel.id and not m.reply_to),
            key=lambda m: m.create_at,
        )
        page = await client.get_channel_posts(channel.id, per_page=500)
        oldest_first = page["order"][::-1]
        assert [_KEY_BY_ID.get(pid) for pid in oldest_first[: len(roots)]] == [m.key for m in roots]
        assert not _KEY_BY_ID.keys() & set(oldest_first[len(roots) :])


async def test_the_archived_channel_holds_only_the_corpus(client) -> None:
    page = await client.get_channel_posts(_ARCHIVED_CHANNEL.id, per_page=50)
    assert {_KEY_BY_ID[pid] for pid in page["order"]} == {
        m.key for m in CORPUS if m.channel == _ARCHIVED_CHANNEL.id
    }


async def test_a_corpus_post_reads_the_same_everywhere(client) -> None:
    for message in CORPUS:
        post_id = _corpus_post_id(message.key)
        post = await client.get_post(post_id)
        thread = await client.get_thread(post_id)
        bulk = (await client.get_posts_bulk([post_id]))[post_id]

        assert post["message"] == bulk.message == message.text
        assert post["channel_id"] == bulk.channel_id == message.channel
        assert post["user_id"] == bulk.user_id == message.author
        assert post["create_at"] == bulk.create_at_ms == message.create_at
        assert post["reply_count"] == bulk.reply_count
        assert (post["root_id"] or None) == bulk.root_id
        assert thread["posts"][post_id] == post


@pytest.mark.parametrize("key", ["c3", "c4"])
async def test_a_corpus_thread_is_its_root_and_replies_from_either_end(client, key) -> None:
    thread = await client.get_thread(_corpus_post_id(key))
    assert [_KEY_BY_ID[pid] for pid in thread["order"]] == ["c3", "c4"]

    root, reply = (thread["posts"][pid] for pid in thread["order"])
    assert root["root_id"] == ""
    assert root["reply_count"] == 1
    assert root["last_reply_at"] == reply["create_at"]
    assert reply["root_id"] == root["id"]


async def test_a_corpus_root_without_replies_carries_no_thread_fields(client) -> None:
    post = await client.get_post(_corpus_post_id("a1"))
    assert post["reply_count"] == 0
    assert not {"last_reply_at", "is_following"} & post.keys()


async def test_a_reply_written_here_joins_the_corpus_thread(client) -> None:
    root_id = _corpus_post_id("j1")
    assert (await client.get_post(root_id))["is_following"] is False
    channel_id = _BY_KEY["j1"].channel
    mine = await client.create_post(channel_id=channel_id, message="Mooi!", root_id=root_id)

    thread = await client.get_thread(root_id)

    assert thread["order"][-1] == mine.id
    root = thread["posts"][root_id]
    assert root["reply_count"] == 2
    assert root["last_reply_at"] == mine.create_at_ms
    assert root["is_following"] is True

    await client.set_thread_following(_ME.id, "team", root_id, following=False)
    assert (await client.get_post(root_id))["is_following"] is False


# --- Searching ------------------------------------------------------------------


@pytest.mark.parametrize("case", QUERIES, ids=lambda c: f"{c.terms}{'|' if c.is_or_search else ''}")
async def test_the_measured_queries(client, case: SearchCase) -> None:
    hits = await _keys(client, case.terms, is_or_search=case.is_or_search)
    assert set(hits) == case.expected
    assert hits == sorted(hits, key=lambda k: _BY_KEY[k].create_at, reverse=True)


@pytest.mark.parametrize("terms", ["", "   ", "!!!", '""', "-", "*", "#"])
async def test_nothing_to_search_for_finds_nothing(client, terms: str) -> None:
    assert await _keys(client, terms) == []


async def test_only_stop_words_find_nothing_even_with_a_modifier(client) -> None:
    assert await _keys(client, f"of in:{_COFFEE}") == []


async def test_only_an_exclusion_finds_nothing(client) -> None:
    """PostgreSQL refuses the query Mattermost builds from it."""
    assert await _keys(client, "-zachte") == []
    assert await _keys(client, f"in:{_COFFEE} -zachte") == []


async def test_a_phrase_and_a_word_can_be_excluded_together(client) -> None:
    assert await _keys(client, 'nachtegaal -"zingt hard" -november') == ["j4", "j2"]


async def test_a_word_and_a_hashtag_are_separate_searches(client) -> None:
    assert await _keys(client, "korenwolf #ZomerPlanning") == ["g5", "d16", "d15"]
    assert await _keys(client, "#zomerplanning #bestaatniet") == []
    assert await _keys(client, "korenwolf -#zomerplanning") == ["g5"]


async def test_the_answer_is_a_post_list_in_the_servers_shape(client) -> None:
    page = await client.search_posts("reünie")
    reply, root = (page["posts"][pid] for pid in page["order"])
    assert reply["root_id"] == root["id"]
    assert reply["reply_count"] == root["reply_count"] == 1
    assert not {"last_reply_at", "is_following"} & (root.keys() | reply.keys())
    # The channel's own copy keeps them.
    assert "last_reply_at" in await client.get_post(root["id"])


# --- Modifiers ------------------------------------------------------------------


@pytest.mark.parametrize("terms", ["from:me", "FROM:@Me", "from: me"])
async def test_from_alone(client, terms: str) -> None:
    hits = await _keys(client, terms)
    assert set(hits) == {m.key for m in CORPUS if m.author == _ME.id}


async def test_from_an_unknown_person_finds_nothing(client) -> None:
    assert await _keys(client, "from:niemand") == []
    assert await _keys(client, "from:niemand nachtegaal") == []


async def test_in_takes_an_id_and_several_mean_any(client) -> None:
    posts = (await client.search_posts(f"in:{_COFFEE}"))["posts"].values()
    assert posts
    assert all(p["channel_id"] == _COFFEE for p in posts)
    assert await _keys(client, f"nachtegaal in:{_COFFEE} in:{_ARCHIVED_CHANNEL.id}") == [
        "j2",
        "j1",
        "j3",
    ]
    assert await _keys(client, "nachtegaal in:bestaatniet") == []


async def test_in_does_not_take_a_channel_name(client) -> None:
    """Mattermost resolves a name within one team, and this search has none."""
    assert await _keys(client, "in:koffiehoek") == []
    assert await _keys(client, "nachtegaal in:pro-sperwer") == []


async def test_a_negated_modifier_turns_it_around(client) -> None:
    assert await _keys(client, "nachtegaal -from:sam") == ["j4", "j2", "j3"]
    assert await _keys(client, f"nachtegaal -in:{_COFFEE}") == ["j4", "j3"]
    assert await _keys(client, "nachtegaal -on:2025-05-12") == ["j4", "j3"]
    assert await _keys(client, "nachtegaal -after:2025-05-11") == ["j3"]


async def test_dates_alone_and_combined(client) -> None:
    assert await _keys(client, "before:2025-01-15") == ["a2", "a1"]
    assert await _keys(client, "after:2025-01-14 before:2025-01-17") == ["a12", "a3"]
    # A date without zeroes is padded, and the last of two counts.
    assert await _keys(client, "before:2025-05-01 before:2025-1-7") == ["a1"]
    assert await _keys(client, "after:2025-05-30 reünie") == []


async def test_on_switches_the_other_dates_off(client) -> None:
    assert await _keys(client, "on:2025-05-30 before:2025-01-01 -after:2025-01-01 from:me") == [
        "j4"
    ]


@pytest.mark.parametrize("modifier", ["before", "after", "on"])
async def test_an_unreadable_date_finds_nothing(client, modifier: str) -> None:
    assert await _keys(client, f"nachtegaal {modifier}:gisteren") == []


@pytest.mark.parametrize(
    ("offset", "day_of_c3", "day_of_c4"),
    [
        # c3 is 2025-03-11 23:52 UTC, its reply c4 2025-03-12 00:07.
        (0, "2025-03-11", "2025-03-12"),
        (3600, "2025-03-12", "2025-03-12"),
        (-18000, "2025-03-11", "2025-03-11"),
    ],
)
async def test_days_start_at_midnight_in_the_callers_zone(
    client, offset: int, day_of_c3: str, day_of_c4: str
) -> None:
    for key, day in (("c3", day_of_c3), ("c4", day_of_c4)):
        previous, following = f"2025-03-{int(day[-2:]) - 1}", f"2025-03-{int(day[-2:]) + 1}"
        for terms, found in (
            (f"on:{day}", True),
            (f"on:{previous}", False),
            (f"on:{following}", False),
            (f"after:{previous}", True),
            (f"after:{day}", False),
            (f"before:{following}", True),
            (f"before:{day}", False),
        ):
            hits = await _keys(client, f"reünie {terms}", time_zone_offset=offset)
            assert (key in hits) is found, (key, terms)


def test_a_day_starts_earlier_east_of_utc() -> None:
    midnight = int(datetime(2025, 3, 12, tzinfo=UTC).timestamp() * 1000)
    assert _day_start_ms("2025-03-12", 0) == midnight
    assert _day_start_ms("2025-03-12", 3600) == midnight - 3_600_000
    assert _day_start_ms("2025-03-12", -18000) == midnight + 18_000_000
    assert _day_start_ms("2025-02-30", 0) is None
    assert _day_start_ms("9999-12-31", 0) is not None


# --- Scope and the cap ------------------------------------------------------------


async def test_the_newest_hundred_come_back(client) -> None:
    page = await client.search_posts("dev-bericht")
    stamps = [page["posts"][pid]["create_at"] for pid in page["order"]]
    assert len(stamps) == _SEARCH_CAP == 100
    assert stamps == sorted(stamps, reverse=True)

    oldest = datetime.fromtimestamp(stamps[-1] / 1000, tz=UTC)
    # Nothing newer than the oldest hit was left out.
    everything = [
        p
        for c in _CHANNELS
        for p in (await client.get_channel_posts(c.id, per_page=500))["posts"].values()
        if "dev-bericht" in p["message"]
    ]
    assert len(everything) > 100
    newer = [p for p in everything if p["create_at"] > oldest.timestamp() * 1000]
    assert {p["id"] for p in newer} <= set(page["order"])


async def test_an_archived_channel_only_on_request(client) -> None:
    assert await _keys(client, f"sperwer in:{_ARCHIVED_CHANNEL.id}") == []
    assert await _keys(client, "nachtegaal") == ["j4", "j2", "j1", "j3"]
    assert await _keys(client, "nachtegaal", include_deleted_channels=False) == ["j4", "j2", "j1"]
    assert await _keys(client, f"in:{_ARCHIVED_CHANNEL.id}", include_deleted_channels=False) == []


async def test_a_message_written_here_is_found_once(client) -> None:
    root = await client.create_post(channel_id=TIMELINE_CHANNEL_ID, message="Een Zeekoet gezien!")
    reply = await client.create_post(
        channel_id=TIMELINE_CHANNEL_ID, message="Zeekoet, echt?", root_id=root.id
    )
    assert sorted(await _keys(client, "zeekoet")) == sorted([root.id, reply.id])
    assert sorted(await _keys(client, "zeekoet from:me")) == sorted([root.id, reply.id])
    assert await _keys(client, "zeekoet from:sam") == []


async def test_a_channel_i_am_not_a_member_of_is_not_searched(client) -> None:
    outside = "devbuitengeslotenxxxxxxxxx"
    root = await client.create_post(channel_id=outside, message="Een zeekoet")
    await client.create_post(channel_id=outside, message="Nog een zeekoet", root_id=root.id)
    assert await _keys(client, "zeekoet") == []
    assert await _keys(client, f"in:{outside}") == []


# --- The parser -------------------------------------------------------------------


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("", []),
        ("Ja, dat klopt!", ["ja", "dat", "klopt"]),
        ("Woo-verzoek", ["woo-verzoek", "woo", "verzoek"]),
        ("Versie v2025.3.31.", ["versie", "v2025.3.31"]),
        (
            "Zie https://Wiki.voorbeeld.nl/a/b hier",
            ["zie", "wiki.voorbeeld.nl/a/b", "wiki.voorbeeld.nl", "/a/b", "hier"],
        ),
        ("één CAFÉ", ["één", "café"]),
        ("snake_case", ["snake", "case"]),
    ],
)
def test_lexemes(text: str, expected: list[str]) -> None:
    assert _search_lexemes(text) == expected


def test_a_term_drops_stop_words_at_its_ends_and_keeps_their_place_inside() -> None:
    assert _search_term('"of the"') is None
    assert _search_term('"the rood of blauw we"') == _SearchTerm(("rood", None, "blauw"))
    term = _search_term('"rood of blauw"')
    assert term is not None
    assert term.found_in(["voor", "rood", "of", "blauw"])
    assert not term.found_in(["rood", "blauw"])
    assert not term.found_in([])


def test_a_prefix_counts_for_every_part_of_a_hyphenated_word() -> None:
    term = _search_term("woo-ver*", prefix=True)
    assert term is not None
    assert term.found_in(_search_lexemes("Een Woo-verzoek"))


def test_modifiers_are_split_from_the_words() -> None:
    assert _split_modifiers('from:sam "a b" -in:random https://x.nl from: noor -"c d" on:') == (
        ['"a b"', "https://x.nl", '-"c d"', "on:"],
        {("from", False): ["sam", "noor"], ("in", True): ["random"]},
    )


def test_an_unclosed_quote_is_ignored() -> None:
    query = _parse_search('"zingt hard')
    assert query.terms == [_SearchTerm(("zingt",)), _SearchTerm(("hard",))]


def test_special_characters_separate_words() -> None:
    query = _parse_search("(rood+blauw) -(gras)")
    assert query.terms == [_SearchTerm(("rood",)), _SearchTerm(("blauw",))]
    assert query.excluded == [_SearchTerm(("gras",))]
