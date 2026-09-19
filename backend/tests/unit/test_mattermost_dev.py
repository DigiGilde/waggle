"""Unit tests for the dev Mattermost mock (devtools.mattermost_dev).

The mock is real, shipped code (guarded only by WAGGLE_DEV_MM_MOCK), so the 100%
backend coverage gate requires exercising every overridden method and both arcs of
its conditionals (search_people's substring filter, get_user_short's known/unknown
split, the anchor's card-message substitution). It is a pure in-memory object: no
DB, no network, no dependency_overrides needed.
"""

from __future__ import annotations

import re
import uuid
from typing import Any

import pytest

from devtools.mattermost_dev import (
    _ANCHOR_INDEX,
    _CHANNELS,
    _ME,
    _PEOPLE,
    _TEAM,
    _TEAM2,
    _THREAD_ROOT_INDEX,
    _TIMELINE_LEN,
    CONTEXT_VARIANTS,
    VARIANT_POST_ID_PREFIX,
    DevMockMattermostClient,
    _timeline_post,
    _timeline_post_id,
    variant_card_fields,
)
from waggle.models.outgoing_post import ChannelType
from waggle.services import mm_targets_service

# A card's saved post id comes from dev-seed or an import, so it is never one of
# the timeline's own ids - that is the case the mock has to survive.
_FOREIGN_ANCHOR = "dev-seed-post-0042"

# Mattermost ids are 26-char lowercase alphanumerics; submit-time validation
# (mm_targets_service) enforces it, so the mock's ids must match or a schedule /
# send fails with "ongeldig kanaal-id".
_MM_ID = re.compile(r"^[a-z0-9]{26}$")

_SAM, _NOOR = _PEOPLE[0], _PEOPLE[1]


def _client() -> DevMockMattermostClient:
    """A root card: its saved post has no thread root of its own."""
    return DevMockMattermostClient()


def _reply_client() -> DevMockMattermostClient:
    return DevMockMattermostClient(saved_root_id="somerootidxxxxxxxxxxxxxxxx")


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


async def test_list_my_teams_returns_both_dev_teams() -> None:
    teams = await _client().list_my_teams()
    assert [t.display_name for t in teams] == ["Dev Team", "Ops Team"]


async def test_list_my_channels_returns_the_fixed_channel_set() -> None:
    channels = await _client().list_my_channels()
    names = {c.display_name for c in channels}
    assert len(channels) == len(_CHANNELS)
    assert {"Town Square", "Random", "Project X"} <= names


async def test_list_my_channel_members_maps_channel_to_last_post_at() -> None:
    members = await _client().list_my_channel_members()
    assert len(members) == len(_CHANNELS)
    assert sorted(members.values()) == sorted(c.last_post_at for c in _CHANNELS)
    # Every channel gets its own value, or recency ordering has ties nobody chose.
    assert len(set(members.values())) == len(_CHANNELS)


async def test_get_channel_returns_a_team_for_a_known_channel() -> None:
    ch = await _client().get_channel(_CHANNELS[0].id)
    assert ch.team_id == _CHANNELS[0].team_id
    assert ch.team_id
    assert ch.name == "town-square"


async def test_get_channel_of_a_dm_has_no_team() -> None:
    # `~channel` only resolves inside a team, so a DM must report none.
    dm = next(c for c in _CHANNELS if c.type == "D")
    assert (await _client().get_channel(dm.id)).team_id == ""


async def test_get_channel_of_an_unknown_id_falls_back_to_the_timeline_channel() -> None:
    ch = await _client().get_channel(_FOREIGN_ANCHOR)
    assert ch.id == _FOREIGN_ANCHOR
    assert ch.team_id == _CHANNELS[0].team_id


async def _tilde(query: str = "", *, channel_id: str | None = None, limit: int = 20):
    """A fresh user/account id per call keeps the target-list cache, which
    outlives a call, out of the assertions. The mock's first channel is the
    posting one, so its team is the same-team one and those rows read `~slug`."""
    return await mm_targets_service.get_channel_candidates(
        _client(),
        uuid.uuid4(),
        uuid.uuid4(),
        query=query,
        channel_id=channel_id or _CHANNELS[0].id,
        limit=limit,
    )


async def test_tilde_candidates_match_name_and_display_name() -> None:
    assert [c.reference for c in await _tilde("town")] == ["~town-square"]
    assert [c.reference for c in await _tilde("Project X")] == ["~project-x"]


async def test_tilde_candidates_offer_public_and_private_but_no_dm() -> None:
    hits = await _tilde()
    assert {c.target.channel_type for c in hits} == {ChannelType.OPEN, ChannelType.PRIVATE}
    assert len(hits) == len([c for c in _CHANNELS if c.type in ("O", "P")])


async def test_tilde_candidates_cross_both_teams_with_the_current_one_first() -> None:
    hits = await _tilde("incidenten")
    assert [c.target.display_name for c in hits] == ["Incidenten", "Ops incidenten"]
    assert [c.same_team for c in hits] == [True, False]
    assert [c.target.team_display_name for c in hits] == [_TEAM.display_name, _TEAM2.display_name]


async def test_tilde_candidates_narrow_on_a_shared_prefix() -> None:
    one_char = {c.reference for c in await _tilde("d")}
    assert one_char >= {"~design", "~dev-frontend", "~dev-backend"}
    assert len(one_char) > 2
    assert [c.reference for c in await _tilde("dev")] == ["~dev-frontend", "~dev-backend"]


async def test_tilde_reference_of_another_team_is_the_channel_url() -> None:
    ops = next(iter(await _tilde("ops-algemeen")))
    assert not ops.same_team
    assert ops.reference == "http://dev-mock.invalid/ops/channels/ops-algemeen"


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


async def test_every_timeline_post_id_is_a_valid_mm_id() -> None:
    assert all(_MM_ID.match(_timeline_post_id(i)) for i in range(_TIMELINE_LEN))


async def test_get_post_gives_a_foreign_anchor_id_the_anchor_slot() -> None:
    post = await _client().get_post(_FOREIGN_ANCHOR)
    assert post["id"] == _FOREIGN_ANCHOR
    assert post["user_id"] in {p.id for p in _PEOPLE}
    # Falsy root_id: _resolve_thread_root reads it to tell a root from a reply.
    assert post["root_id"] == ""


async def test_get_post_returns_a_timeline_post_under_its_own_id() -> None:
    client = _client()
    page = await client.get_channel_posts("chan", before=_FOREIGN_ANCHOR)
    pid = page["order"][0]
    post = await client.get_post(pid)
    assert post["id"] == pid
    assert post["message"] == page["posts"][pid]["message"]


async def test_channel_posts_frame_the_anchor_newest_first_without_repeating_it() -> None:
    client = _client()
    before = await client.get_channel_posts("chan", before=_FOREIGN_ANCHOR, per_page=5)
    after = await client.get_channel_posts("chan", after=_FOREIGN_ANCHOR, per_page=5)

    assert len(before["order"]) == 5
    assert len(after["order"]) == 5
    assert set(before["order"]).isdisjoint(after["order"])
    assert _FOREIGN_ANCHOR not in before["posts"]
    assert _FOREIGN_ANCHOR not in after["posts"]
    assert all(p["channel_id"] == "chan" for p in before["posts"].values())

    times = [before["posts"][pid]["create_at"] for pid in before["order"]]
    assert times == sorted(times, reverse=True)
    assert max(times) < min(after["posts"][pid]["create_at"] for pid in after["order"])


async def test_paging_both_ways_terminates_at_the_channel_edges() -> None:
    """The window has to run out, or the load-more button never disappears."""
    client = _client()

    async def walk(direction: str) -> int:
        cursor, total = _FOREIGN_ANCHOR, 0
        for _ in range(_TIMELINE_LEN):
            page = await client.get_channel_posts("chan", **{direction: cursor}, per_page=5)
            if not page["order"]:
                return total
            total += len(page["order"])
            # `order` is newest first: page back from its oldest, forward from its newest.
            cursor = page["order"][-1] if direction == "before" else page["order"][0]
        raise AssertionError(f"paging {direction} never ran out")

    assert await walk("before") == _ANCHOR_INDEX
    assert await walk("after") == _TIMELINE_LEN - 1 - _ANCHOR_INDEX


async def test_channel_posts_without_a_cursor_returns_the_newest_page() -> None:
    page = await _client().get_channel_posts("chan", per_page=3)
    assert len(page["order"]) == 3
    assert page["posts"][page["order"][0]]["create_at"] == max(
        p["create_at"] for p in page["posts"].values()
    )


async def test_the_anchor_gets_a_body_of_its_own_rather_than_the_slot_it_borrows() -> None:
    # A refs-only card hands over no text, so the body comes from the post id.
    # Without this every card in the list read as the anchor slot's own wording.
    post = await _client().get_post(_FOREIGN_ANCHOR)
    assert post["id"] == _FOREIGN_ANCHOR
    assert post["message"] != _timeline_post(_ANCHOR_INDEX, "chan")["message"]


async def test_two_cards_do_not_share_one_body() -> None:
    client = _client()
    first = await client.get_post("dev-seed-post-0042")
    second = await client.get_post("dev-seed-post-0043")
    assert first["message"] != second["message"]


async def test_the_same_card_reads_the_same_in_bulk_as_on_its_own() -> None:
    client = _client()
    single = await client.get_post(_FOREIGN_ANCHOR)
    bulk = await client.get_posts_bulk([_FOREIGN_ANCHOR])
    assert bulk[_FOREIGN_ANCHOR].message == single["message"]
    assert bulk[_FOREIGN_ANCHOR].user_id == single["user_id"]


async def test_get_thread_keeps_the_cards_own_body_and_leaves_the_rest_synthetic() -> None:
    thread = await _reply_client().get_thread(_FOREIGN_ANCHOR)
    others = [pid for pid in thread["order"] if pid != _FOREIGN_ANCHOR]
    own = (await _client().get_post(_FOREIGN_ANCHOR))["message"]

    assert thread["posts"][_FOREIGN_ANCHOR]["message"] == own
    assert all("Dev-mock" in thread["posts"][pid]["message"] for pid in others)


async def test_a_reply_cards_thread_hangs_off_a_channel_post_with_the_anchor_mid_thread() -> None:
    # The nested timeline needs a root the channel window also carries, or the
    # thread can only be shown at the anchor's own slot.
    thread = await _reply_client().get_thread(_FOREIGN_ANCHOR)
    order = thread["order"]

    assert len(order) == 11
    assert order[0] == _timeline_post_id(_THREAD_ROOT_INDEX)
    assert order.index(_FOREIGN_ANCHOR) == 5


async def test_a_root_cards_thread_starts_at_the_saved_post_itself() -> None:
    thread = await _client().get_thread(_FOREIGN_ANCHOR)
    order = thread["order"]

    assert len(order) == 11
    assert order[0] == _FOREIGN_ANCHOR
    assert order.count(_FOREIGN_ANCHOR) == 1


async def test_a_root_cards_thread_root_is_the_post_the_window_appends() -> None:
    """Both copies of the anchor must agree, or the nested view shows two texts."""
    client = _client()
    thread = await client.get_thread(_FOREIGN_ANCHOR)
    assert thread["posts"][_FOREIGN_ANCHOR] == await client.get_post(_FOREIGN_ANCHOR)


async def test_get_thread_root_is_empty_and_every_reply_points_at_it() -> None:
    for client in (_client(), _reply_client()):
        thread = await client.get_thread(_FOREIGN_ANCHOR)
        order = thread["order"]
        root_id = order[0]

        assert thread["posts"][root_id]["root_id"] == ""
        assert all(thread["posts"][pid]["root_id"] == root_id for pid in order[1:])
        assert all(_MM_ID.match(pid) for pid in order if pid != _FOREIGN_ANCHOR)

        times = [thread["posts"][pid]["create_at"] for pid in order]
        assert times == sorted(times)


async def test_thread_replies_are_worded_apart_from_the_channel_timeline() -> None:
    """Both views render the same way; identical text makes them one view."""
    client = _reply_client()
    thread = await client.get_thread(_FOREIGN_ANCHOR)
    root_id = thread["order"][0]
    window = await client.get_channel_posts("chan", per_page=5)

    timeline_texts = {p["message"] for p in window["posts"].values()}
    reply_texts = {p["message"] for pid, p in thread["posts"].items() if pid != root_id}
    assert timeline_texts.isdisjoint(reply_texts)
    assert "thread" in thread["posts"][root_id]["message"]


async def test_the_shared_root_reads_the_same_in_both_views() -> None:
    client = _reply_client()
    thread = await client.get_thread(_FOREIGN_ANCHOR)
    root_id = thread["order"][0]
    window = await client.get_channel_posts(_CHANNELS[0].id, before=_FOREIGN_ANCHOR, per_page=5)

    assert root_id in window["posts"]
    assert window["posts"][root_id] == thread["posts"][root_id]


async def test_get_thread_is_stable_across_calls() -> None:
    # _detect_thread_change diffs a live thread against a stored baseline; a
    # mock that answered differently each time would report phantom replies.
    client = _client()
    assert await client.get_thread(_FOREIGN_ANCHOR) == await client.get_thread(_FOREIGN_ANCHOR)


# --- Channel-context variants -------------------------------------------------
#
# dev-seed builds one card per CONTEXT_VARIANTS entry and names the case in the
# card's own text. A shape that does not match its slug therefore ships a card
# whose label lies, which is worse than no test data at all.


def _variant_client(slug: str) -> tuple[DevMockMattermostClient, str]:
    fields = variant_card_fields(slug)
    client = DevMockMattermostClient(fields["thread_root_id"])
    return client, str(fields["post_id"])


@pytest.mark.parametrize("slug", list(CONTEXT_VARIANTS))
async def test_every_variant_serves_the_thread_shape_it_names(slug: str) -> None:
    replies, saved_pos = CONTEXT_VARIANTS[slug]
    client, post_id = _variant_client(slug)
    order = (await client.get_thread(post_id))["order"]

    assert len(order) == replies + 1
    assert order.index(post_id) == saved_pos


@pytest.mark.parametrize("slug", list(CONTEXT_VARIANTS))
async def test_variant_card_fields_agree_with_the_thread_the_mock_serves(slug: str) -> None:
    replies, saved_pos = CONTEXT_VARIANTS[slug]
    fields = variant_card_fields(slug)
    client, post_id = _variant_client(slug)
    thread = await client.get_thread(post_id)
    root_id = thread["order"][0]

    # A saved reply must declare a root, or the card renders as a root card.
    assert fields["thread_root_id"] == (root_id if saved_pos else None)
    # The count is served, not stored: it is what puts "Toon de thread" on a
    # root card, and a refs-only card has nowhere to keep it.
    bulk = await client.get_posts_bulk([post_id])
    assert bulk[post_id].reply_count == (0 if saved_pos else replies)


@pytest.mark.parametrize("slug", ["reply-many", "reply-only"])
async def test_a_saved_reply_roots_its_thread_on_a_post_the_window_carries(slug: str) -> None:
    client, post_id = _variant_client(slug)
    thread = await client.get_thread(post_id)
    window = await client.get_channel_posts(_CHANNELS[0].id, before=post_id, per_page=5)

    assert thread["order"][0] == _timeline_post_id(_THREAD_ROOT_INDEX)
    assert thread["order"][0] in window["posts"]


@pytest.mark.parametrize("slug", ["root-many", "root-one"])
async def test_a_saved_root_is_its_own_thread_root(slug: str) -> None:
    client, post_id = _variant_client(slug)
    thread = await client.get_thread(post_id)

    assert thread["order"][0] == post_id
    # The variant card says what the panel below it should be doing.
    assert thread["posts"][post_id]["message"].startswith("**Variant ")


async def test_the_no_thread_variant_is_a_single_post() -> None:
    """The window falls back to a flat channel only when there is no reply at all."""
    client, post_id = _variant_client("no-thread")
    thread = await client.get_thread(post_id)

    assert thread["order"] == [post_id]
    assert thread["posts"][post_id]["root_id"] == ""


async def test_an_unrecognised_variant_slug_keeps_the_default_long_thread() -> None:
    client = DevMockMattermostClient()
    thread = await client.get_thread(VARIANT_POST_ID_PREFIX + "nonsense")
    assert len(thread["order"]) == 11


def _files(post: dict[str, Any]) -> list[dict[str, Any]]:
    return post.get("metadata", {}).get("files", [])


def _reactions(post: dict[str, Any]) -> list[dict[str, Any]]:
    return post.get("metadata", {}).get("reactions", [])


async def test_the_channel_window_carries_an_image_and_a_non_image_file() -> None:
    client = _client()
    before = await client.get_channel_posts("chan", before=_FOREIGN_ANCHOR, per_page=5)
    after = await client.get_channel_posts("chan", after=_FOREIGN_ANCHOR, per_page=5)
    mimes = {
        f["mime_type"]
        for page in (before, after)
        for post in page["posts"].values()
        for f in _files(post)
    }

    assert "image/png" in mimes
    assert mimes - {"image/png"}


async def test_every_attachment_id_is_one_the_file_proxy_and_fake_mm_accept() -> None:
    """`/api/mm/file/{id}` rejects a non-alphanumeric id, and fake-mm picks the
    fixture by prefix - either miss renders as a broken attachment."""
    client = _reply_client()
    window = await client.get_channel_posts("chan", per_page=_TIMELINE_LEN)
    thread = await client.get_thread(_FOREIGN_ANCHOR)
    ids = [
        f["id"]
        for source in (window["posts"], thread["posts"])
        for post in source.values()
        for f in _files(post)
    ]

    assert ids
    assert all(fid.isalnum() and len(fid) <= 32 for fid in ids), ids
    assert all(fid.startswith(("devimg", "devpdf", "devhtml")) for fid in ids), ids


async def test_a_post_without_extras_carries_empty_metadata() -> None:
    post = await _client().get_post("dev-seed-post-0041")
    assert post["metadata"] == {}


async def test_some_cards_carry_a_file_so_a_row_has_an_attachment_to_draw() -> None:
    client = _client()
    files = [f for n in range(21) for f in _files(await client.get_post(f"dev-seed-post-{n:04d}"))]
    assert files
    assert all(f["id"].startswith(("devimg", "devpdf", "devhtml")) for f in files), files


async def test_the_thread_root_of_a_reply_card_carries_several_reactions() -> None:
    client, post_id = _variant_client("reply-many")
    thread = await client.get_thread(post_id)
    root = thread["posts"][thread["order"][0]]

    assert len({r["emoji_name"] for r in _reactions(root)}) >= 3


async def test_a_folded_reply_carries_a_reaction_and_an_attachment() -> None:
    """The folded rows are the ones a tester only sees after opening the collapse
    row; without extras there the fold has nothing to reveal."""
    client, post_id = _variant_client("root-many")
    thread = await client.get_thread(post_id)
    folded = [thread["posts"][pid] for pid in thread["order"][1:] if pid != post_id]

    assert any(_reactions(p) for p in folded)
    assert any(_files(p) for p in folded)


async def test_every_reaction_names_a_post_and_a_user_the_mock_resolves() -> None:
    client = _reply_client()
    window = await client.get_channel_posts("chan", per_page=_TIMELINE_LEN)
    thread = await client.get_thread(_FOREIGN_ANCHOR)
    reacted = [
        (pid, rx)
        for source in (window["posts"], thread["posts"])
        for pid, post in source.items()
        for rx in _reactions(post)
    ]
    users = await client.get_users_by_ids([rx["user_id"] for _, rx in reacted])

    assert reacted
    # A reactor the user map misses renders as a nameless entry in the bar.
    assert all(rx["user_id"] in users for _, rx in reacted)
    assert all(rx["post_id"] == pid for pid, rx in reacted)


async def test_at_least_one_reaction_is_the_dev_users_own() -> None:
    """`mine` styling and the "Jij" reactor entry need a reaction of my own."""
    thread = await _reply_client().get_thread(_FOREIGN_ANCHOR)
    owners = {rx["user_id"] for p in thread["posts"].values() for rx in _reactions(p)}
    assert _ME.id in owners


async def test_the_dev_user_resolves_like_anyone_else() -> None:
    client = _client()
    users = await client.get_users_by_ids([_ME.id])
    short = await client.get_user_short(_ME.id)

    assert users[_ME.id]["username"] == "me"
    assert short.display_name == _ME.display_name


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


async def test_the_window_gives_some_neighbours_a_reply_count() -> None:
    from devtools.mattermost_dev import _TIMELINE_REPLIES

    client = _client()
    page = await client.get_channel_posts(_CHANNELS[0].id, per_page=20)
    counts = {p["id"]: p.get("reply_count", 0) for p in page["posts"].values()}

    for index, replies in _TIMELINE_REPLIES.items():
        assert counts[_timeline_post_id(index)] == replies


async def test_a_neighbour_root_serves_its_own_small_thread() -> None:
    from devtools.mattermost_dev import _TIMELINE_REPLIES

    index, replies = next(iter(_TIMELINE_REPLIES.items()))
    root_id = _timeline_post_id(index)
    client = _client()

    thread = await client.get_thread(root_id)

    assert len(thread["order"]) == replies + 1
    assert thread["posts"][root_id]["root_id"] == ""
    others = [p for pid, p in thread["posts"].items() if pid != root_id]
    assert all(p["root_id"] == root_id for p in others)


async def test_the_saved_anchor_never_carries_a_reply_count() -> None:
    anchor = await _client().get_post(_FOREIGN_ANCHOR)
    assert anchor["reply_count"] == 0


async def test_bulk_posts_channel_and_team_serve_the_content_endpoint() -> None:
    """Refs-only cards fetch content through get_posts_bulk + get_channel +
    the team lookups; the preview mock must answer all of them in memory."""
    client = _client()
    posts = await client.get_posts_bulk(["dev-post-1", "dev-post-2"])
    assert set(posts) == {"dev-post-1", "dev-post-2"}
    post = posts["dev-post-1"]
    assert post.message
    assert post.channel_id

    channel = await client.get_channel(post.channel_id)
    assert channel is not None
    assert channel.display_name

    assert await client.get_team_slug(channel.team_id) == "dev"
    assert await client.get_team_display_name(channel.team_id) == "Dev Team"
