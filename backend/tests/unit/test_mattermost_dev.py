"""Unit tests for the dev Mattermost mock (waggle.integrations.mattermost_dev).

The mock is real, shipped code (guarded only by WAGGLE_DEV_MM_MOCK), so the 100%
backend coverage gate requires exercising every overridden method and both arcs of
its two conditionals (search_people's substring filter, get_user_short's
known/unknown split). It is a pure in-memory object: no DB, no network, no
dependency_overrides needed.
"""

from __future__ import annotations

import re

from waggle.integrations.mattermost_dev import _ME, _PEOPLE, DevMockMattermostClient

# Mattermost ids are 26-char lowercase alphanumerics; submit-time validation
# (mm_targets_service) enforces it, so the mock's ids must match or a schedule /
# send fails with "ongeldig kanaal-id".
_MM_ID = re.compile(r"^[a-z0-9]{26}$")

_SAM, _NOOR = _PEOPLE[0], _PEOPLE[1]


def _client() -> DevMockMattermostClient:
    return DevMockMattermostClient()


def test_base_url_is_the_invalid_dev_host() -> None:
    # A deliberately unroutable host: the mock never issues a request, but if an
    # un-overridden inherited method ever did, it must not reach a real server.
    assert _client().base_url == "http://dev-mock.invalid/api/v4"


async def test_every_channel_and_person_id_is_a_valid_mm_id() -> None:
    client = _client()
    channels = await client.list_my_channels()
    assert all(_MM_ID.match(c.id) for c in channels), [c.id for c in channels]
    assert all(_MM_ID.match(p.id) for p in _PEOPLE)
    assert _MM_ID.match(_ME.id)


async def test_verify_token_returns_the_fixed_dev_user() -> None:
    me = await _client().verify_token()
    assert me.username == "me"
    assert me.id == _ME.id


async def test_list_my_teams_returns_the_single_dev_team() -> None:
    teams = await _client().list_my_teams()
    assert len(teams) == 1
    assert teams[0].display_name == "Dev Team"


async def test_list_my_channels_returns_the_fixed_channel_set() -> None:
    channels = await _client().list_my_channels()
    names = {c.display_name for c in channels}
    assert len(channels) == 4
    assert {"Town Square", "Random", "Project X"} <= names


async def test_list_my_channel_members_maps_channel_to_last_post_at() -> None:
    members = await _client().list_my_channel_members()
    assert len(members) == 4
    assert sorted(members.values()) == [3000, 4000, 4500, 5000]


async def test_search_people_filters_on_substring_match_and_miss() -> None:
    # 'sam' matches Sam (both arcs of the comprehension filter: one kept, two
    # dropped), so noor/alex are excluded.
    hits = await _client().search_people("sam")
    assert [p.username for p in hits] == ["sam"]


async def test_search_people_matches_on_display_name_too() -> None:
    hits = await _client().search_people("bakker")
    assert [p.username for p in hits] == ["noor"]


async def test_search_people_returns_empty_when_nothing_matches() -> None:
    assert await _client().search_people("zzz-nobody") == []


async def test_search_people_honours_the_limit() -> None:
    # Empty query matches everyone; limit slices the result.
    hits = await _client().search_people("", limit=2)
    assert len(hits) == 2


async def test_autocomplete_users_filters_on_the_query() -> None:
    hits = await _client().autocomplete_users("chan", "sam")
    assert [p.username for p in hits] == ["sam"]


async def test_list_channel_members_returns_the_fixed_people() -> None:
    members = await _client().list_channel_members("chan")
    assert {p.username for p in members} == {"sam", "noor", "alex"}


async def test_is_team_member_is_always_true() -> None:
    assert await _client().is_team_member(_ME.id, _SAM.id) is True


async def test_get_user_short_returns_the_known_person() -> None:
    short = await _client().get_user_short(_SAM.id)
    assert short.username == "sam"
    assert short.display_name == "Sam Vega"


async def test_get_user_short_echoes_an_unknown_id() -> None:
    short = await _client().get_user_short("unknownuseridxxxxxxxxxxxxxx")
    assert short.id == "unknownuseridxxxxxxxxxxxxxx"
    assert short.username == "unknownuseridxxxxxxxxxxxxxx"
    assert short.display_name == "unknownuseridxxxxxxxxxxxxxx"


async def test_get_users_by_ids_resolves_known_and_skips_unknown() -> None:
    users = await _client().get_users_by_ids([_NOOR.id, "nobodyxxxxxxxxxxxxxxxxxxxx0"])
    assert set(users) == {_NOOR.id}
    assert users[_NOOR.id]["username"] == "noor"
    assert users[_NOOR.id]["first_name"] == "Noor"
    assert users[_NOOR.id]["last_name"] == "Bakker"


async def test_get_users_by_ids_empty_input() -> None:
    assert await _client().get_users_by_ids([]) == {}


async def test_create_direct_channel_returns_a_valid_dm_channel() -> None:
    ch = await _client().create_direct_channel(_ME.id, _NOOR.id)
    assert _MM_ID.match(ch.id)
    assert ch.name == f"{_ME.id}__{_NOOR.id}"
    assert ch.type == "D"


async def test_create_post_pretends_to_send() -> None:
    post = await _client().create_post(channel_id=_SAM.id, message="hallo")
    assert post.id.startswith("dev-post-")
    assert post.message == "hallo"
    assert post.root_id is None


async def test_create_post_preserves_the_thread_root() -> None:
    post = await _client().create_post(channel_id=_SAM.id, message="reply", root_id="root-1")
    assert post.root_id == "root-1"


async def test_upload_file_pretends_to_park_the_bytes() -> None:
    up = await _client().upload_file(channel_id=_SAM.id, filename="a.txt", content=b"abc")
    assert up.id.startswith("dev-file-")
    assert up.name == "a.txt"
    assert up.size == 3
