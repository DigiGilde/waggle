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
from datetime import UTC, datetime
from typing import Any

import pytest

from devtools.mattermost_dev import (
    _ANCHOR_INDEX,
    _ARCHIVED_CHANNEL,
    _CHANNELS,
    _INITIAL_MEMBERSHIPS,
    _ME,
    _PEOPLE,
    _TEAM,
    _TEAM2,
    _THREAD_ROOT_INDEX,
    _TIMELINE_LEN,
    _UNREAD_CUSTOM_EMOJI_POS,
    CONTEXT_VARIANTS,
    TIMELINE_CHANNEL_ID,
    DevMockMattermostClient,
    _created_posts,
    _timeline_post,
    _timeline_post_id,
    _unread_post_id,
    dev_channels,
    reset_dev_mock_state,
    seed_post_id,
    variant_card_fields,
    variant_post_id,
)
from waggle.integrations.mattermost import MMCustomStatus
from waggle.models.outgoing_post import ChannelType
from waggle.services import mm_targets_service
from waggle.services.unread_service import mention_count, unread_count


@pytest.fixture(autouse=True)
def _dev_mock_state():
    """The channel/thread state the Postvak write endpoints mutate is
    process-wide (see reset_dev_mock_state's docstring): without a reset a
    test order dependency would leak "Klaar tot hier" clicks between tests."""
    reset_dev_mock_state()
    yield
    reset_dev_mock_state()


# A card's saved post id comes from dev-seed or an import, so it is never one of
# the timeline's own ids - that is the case the mock has to survive.
_FOREIGN_ANCHOR = seed_post_id(42, TIMELINE_CHANNEL_ID)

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
    assert [t.display_name for t in teams] == ["Digitale Overheid", "Beheer en Operatie"]
    # A display name equal to its slug would hide a display-name bug in the UI.
    assert all(t.display_name != t.name for t in teams)


async def test_list_my_channels_returns_the_fixed_channel_set() -> None:
    channels = await _client().list_my_channels()
    names = {c.display_name for c in channels}
    assert len(channels) == len(_CHANNELS)
    assert {"Town Square", "Random", "Project X"} <= names


def test_every_channel_has_its_own_last_post_at() -> None:
    # Or recency ordering has ties nobody chose.
    stamps = [c.last_post_at for c in (*_CHANNELS, _ARCHIVED_CHANNEL)]
    assert len(set(stamps)) == len(stamps)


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
    first = await client.get_post(seed_post_id(42, TIMELINE_CHANNEL_ID))
    second = await client.get_post(seed_post_id(43, TIMELINE_CHANNEL_ID))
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
    thread = await client.get_thread("devvariantnonsensexxxxxxxx")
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
    post = await _client().get_post(seed_post_id(41, TIMELINE_CHANNEL_ID))
    assert post["metadata"] == {}


async def test_some_cards_carry_a_file_so_a_row_has_an_attachment_to_draw() -> None:
    client = _client()
    files = [
        f
        for n in range(21)
        for f in _files(await client.get_post(seed_post_id(n, TIMELINE_CHANNEL_ID)))
    ]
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
    assert _MM_ID.match(post.id)
    assert post.message == "hallo"
    assert post.root_id is None


async def test_every_created_post_gets_an_id_of_its_own() -> None:
    client = _client()
    ids = {(await client.create_post(channel_id=_SAM.id, message="hallo")).id for _ in range(20)}
    assert len(ids) == 20
    assert all(_MM_ID.match(pid) for pid in ids)


async def test_create_post_preserves_the_thread_root() -> None:
    post = await _client().create_post(channel_id=_SAM.id, message="reply", root_id="root-1")
    assert post.root_id == "root-1"


async def test_a_marked_post_is_found_again() -> None:
    client = _client()
    post = await client.create_post(channel_id=_SAM.id, message="hallo", marker="m-1")
    since = datetime.now(UTC)
    found = await client.find_marked_post(_SAM.id, "m-1", since=since)
    assert found is not None
    assert found.id == post.id
    assert await client.find_marked_post(_SAM.id, "m-2", since=since) is None


async def test_list_new_posts_returns_what_was_sent_since() -> None:
    client = _client()
    post = await client.create_post(channel_id=_SAM.id, message="hallo")
    assert [p["id"] for p in await client.list_new_posts(_SAM.id, 0)] == [post.id]
    assert await client.list_new_posts(_SAM.id, post.create_at_ms) == []


async def test_upload_file_pretends_to_park_the_bytes() -> None:
    up = await _client().upload_file(channel_id=_SAM.id, filename="a.txt", content=b"abc")
    assert up.id.startswith("dev-file-")
    assert up.name == "a.txt"
    assert up.size == 3


async def test_the_window_gives_some_neighbours_a_reply_count() -> None:
    from devtools.mattermost_dev import _TIMELINE_REPLIES

    client = _client()
    # A timeline cursor, as a card's window passes: without one the channel
    # answers with its own history.
    page = await client.get_channel_posts(
        _CHANNELS[0].id, before=_timeline_post_id(_TIMELINE_LEN - 1), per_page=20
    )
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
    assert await client.get_team_display_name(channel.team_id) == "Digitale Overheid"


# --- Postvak: channel variety, unread state, sidebar, read-cursor writes -----


def _by_name(slug: str):
    return next(c for c in _CHANNELS if c.name == slug)


_RANDOM = _by_name("random")
_PROJECT_X = _by_name("project-x")
_AANKOND = _by_name("aankondigingen")
_DESIGN = _by_name("design")


async def test_the_channel_set_has_every_deviation_the_postvak_draws() -> None:
    """lock-closed (private), person (DM), person-2 (group), speaker-slash
    (muted) all need at least one channel to render, or the row list looks
    the same as before this fixture was widened."""
    types = {c.type for c in _CHANNELS}
    assert {"O", "P", "D", "G"} <= types
    assert any(m.muted for m in _INITIAL_MEMBERSHIPS.values())
    assert len({c.team_id for c in _CHANNELS if c.team_id}) == 2


async def test_dev_channels_mirrors_the_channel_set() -> None:
    assert dev_channels() == tuple(_CHANNELS)


async def test_list_my_channel_memberships_covers_every_channel_and_the_archived_one() -> None:
    memberships = await _client().list_my_channel_memberships()
    assert {m.channel_id for m in memberships} == {c.id for c in (*_CHANNELS, _ARCHIVED_CHANNEL)}


async def test_an_archived_channel_is_only_known_by_id_or_on_request() -> None:
    client = _client()
    assert _ARCHIVED_CHANNEL.delete_at > 0
    assert _ARCHIVED_CHANNEL.id not in {c.id for c in await client.list_my_channels()}
    assert await client.list_my_channels(include_deleted=True) == [*_CHANNELS, _ARCHIVED_CHANNEL]

    channel = await client.get_channel(_ARCHIVED_CHANNEL.id)
    assert channel.archived
    assert not (await client.get_channel(_CHANNELS[0].id)).archived
    assert channel.display_name == _ARCHIVED_CHANNEL.display_name
    assert channel.team_id == _TEAM.id
    assert (await client.get_unread_posts(_ME.id, channel.id))["order"] == []


async def test_a_muted_channel_keeps_its_unread_and_its_mentions() -> None:
    channel = _AANKOND
    member = next(
        m for m in await _client().list_my_channel_memberships() if m.channel_id == channel.id
    )
    assert member.muted
    assert unread_count(channel, member, crt=True) > 0
    assert mention_count(member, crt=True) > 0


async def test_an_unmuted_channel_with_a_gap_reads_as_unread() -> None:
    channel = _PROJECT_X
    member = next(
        m for m in await _client().list_my_channel_memberships() if m.channel_id == channel.id
    )
    assert not member.muted
    assert unread_count(channel, member, crt=True) > 0


async def test_a_fully_read_channel_has_no_gap() -> None:
    channel = _RANDOM
    member = next(
        m for m in await _client().list_my_channel_memberships() if m.channel_id == channel.id
    )
    assert unread_count(channel, member, crt=True) == 0
    assert mention_count(member, crt=False) == 0


async def test_get_collapsed_threads_setting_is_always_on() -> None:
    assert await _client().get_collapsed_threads_setting() == "always_on"


async def test_get_user_preference_answers_something_rather_than_hitting_http() -> None:
    assert (
        await _client().get_user_preference(_ME.id, "display_settings", "collapsed_reply_threads")
        == "on"
    )


async def test_list_sidebar_categories_differs_per_team() -> None:
    client = _client()
    dev_cats = await client.list_sidebar_categories(_ME.id, _TEAM.id)
    ops_cats = await client.list_sidebar_categories(_ME.id, _TEAM2.id)

    assert {c.type for c in dev_cats} >= {"favorites", "direct_messages", "channels", "custom"}
    assert ops_cats
    assert TIMELINE_CHANNEL_ID not in {cid for c in ops_cats for cid in c.channel_ids}


async def test_list_sidebar_categories_of_an_unknown_team_is_empty() -> None:
    assert await _client().list_sidebar_categories(_ME.id, "unknown-teamxxxxxxxxxxxxxxx") == []


async def test_the_team_order_differs_from_the_alphabet() -> None:
    client = _client()
    order = await client.get_team_order(_ME.id)
    names = {t.id: t.display_name for t in await client.list_my_teams()}
    assert [names[tid] for tid in order] == ["Digitale Overheid", "Beheer en Operatie"]


async def test_the_sidebar_shows_every_kind_of_arrangement() -> None:
    client = _client()
    cats = await client.list_sidebar_categories(_ME.id, _TEAM.id)
    assert {c.team_id for c in cats} == {_TEAM.id}
    assert {c.team_id for c in await client.list_sidebar_categories(_ME.id, _TEAM2.id)} == {
        _TEAM2.id
    }
    by_type = {c.type: c for c in cats}
    assert by_type["custom"].sorting == "manual"

    types = {c.id: c.type for c in _CHANNELS}
    assert "D" in {types[cid] for cid in by_type["favorites"].channel_ids}
    assert [types[cid] for cid in by_type["direct_messages"].channel_ids] == ["G"]
    # A channel sits in one category per team.
    placed = [cid for c in cats for cid in c.channel_ids]
    assert len(placed) == len(set(placed))


async def test_a_muted_category_still_seeds_feed_priority() -> None:
    """seed_priority reads categories[*].muted, and the mock's Projecten
    category is the only muted one: it is what makes Meelezen non-empty."""
    from waggle.services.unread_service import seed_priority

    cats = await _client().list_sidebar_categories(_ME.id, _TEAM.id)
    assert seed_priority(cats, _PROJECT_X.id, muted=False) == "feed"
    assert seed_priority(cats, TIMELINE_CHANNEL_ID, muted=False) == "top"


async def test_list_unread_threads_reports_two_threads_in_one_channel() -> None:
    """Both live in Town Square, and their replies interleave in time: that is
    the case a Postvak row's single stream has to weave rather than regroup."""
    threads, total = await _client().list_unread_threads(_ME.id, _TEAM.id)
    assert total == len(threads) == 2
    assert {t.channel_id for t in threads} == {TIMELINE_CHANNEL_ID}
    assert all(t.unread_replies > 0 for t in threads)


async def test_list_unread_threads_of_another_team_is_empty() -> None:
    threads, total = await _client().list_unread_threads(_ME.id, _TEAM2.id)
    assert threads == []
    assert total == 0


async def test_get_unread_posts_returns_context_and_unread_posts_in_order() -> None:
    page = await _client().get_unread_posts(_ME.id, _PROJECT_X.id, limit_before=5, limit_after=5)
    posts = [page["posts"][pid] for pid in page["order"]]

    assert posts
    assert all(p["channel_id"] == _PROJECT_X.id for p in posts)
    times = [p["create_at"] for p in posts]
    assert times == sorted(times)


async def test_get_unread_posts_honours_limit_after() -> None:
    wide = await _client().get_unread_posts(_ME.id, _PROJECT_X.id, limit_before=0, limit_after=100)
    narrow = await _client().get_unread_posts(_ME.id, _PROJECT_X.id, limit_before=0, limit_after=1)
    assert len(narrow["order"]) <= 1
    assert len(narrow["order"]) <= len(wide["order"])


async def test_get_unread_posts_names_a_prev_post_until_the_history_runs_out() -> None:
    shallow = await _client().get_unread_posts(_ME.id, _PROJECT_X.id, limit_before=0, limit_after=5)
    deep = await _client().get_unread_posts(_ME.id, _PROJECT_X.id, limit_before=200, limit_after=5)

    assert shallow["prev_post_id"]
    assert shallow["prev_post_id"] not in shallow["order"]
    assert "prev_post_id" not in deep


async def test_get_unread_posts_of_an_unknown_channel_is_empty() -> None:
    page = await _client().get_unread_posts(_ME.id, "unknown-channelxxxxxxxxxxxx")
    assert page == {"order": [], "posts": {}}


async def test_get_post_resolves_a_synthetic_unread_post_to_its_channel() -> None:
    page = await _client().get_unread_posts(_ME.id, _PROJECT_X.id, limit_before=1, limit_after=1)
    post_id = page["order"][-1]
    fetched = await _client().get_post(post_id)
    assert fetched["channel_id"] == _PROJECT_X.id
    assert fetched["id"] == post_id


async def test_an_unread_post_without_replies_is_its_own_thread_in_its_own_channel() -> None:
    """A Postvak concept on a standalone message opens that message's thread;
    a thread from Town Square would be refused as another channel's."""
    post_id = _unread_post_id(_PROJECT_X.id, 5)

    thread = await _client().get_thread(post_id)

    assert thread["order"] == [post_id]
    assert thread["posts"][post_id]["channel_id"] == _PROJECT_X.id


async def test_get_post_of_an_unread_id_with_an_out_of_range_channel_index_falls_back() -> None:
    """The "devu<idx>..." shape matches but idx names no real channel - a
    stale id from a shrunk _CHANNELS list should not crash the mock."""
    post = await _client().get_post("devu999p5xxxxxxxxxxxxxxxxx")
    assert post["channel_id"] == TIMELINE_CHANNEL_ID


async def test_set_post_unread_catches_the_channel_up_to_that_post() -> None:
    client = _client()
    before = next(
        m for m in await client.list_my_channel_memberships() if m.channel_id == _PROJECT_X.id
    )
    page = await client.get_unread_posts(_ME.id, _PROJECT_X.id, limit_before=0, limit_after=1)
    post_id = page["order"][0]

    await client.set_post_unread(_ME.id, post_id)

    after = next(
        m for m in await client.list_my_channel_memberships() if m.channel_id == _PROJECT_X.id
    )
    assert after.msg_count_root > before.msg_count_root
    assert after.last_viewed_at_ms > before.last_viewed_at_ms


async def test_set_post_unread_on_an_unrecognised_post_id_is_a_no_op() -> None:
    client = _client()
    before = await client.list_my_channel_memberships()
    await client.set_post_unread(_ME.id, "not-a-mock-post-id")
    assert await client.list_my_channel_memberships() == before


async def test_set_post_unread_on_an_already_read_context_post_is_a_no_op() -> None:
    """A context (already-read) post has a negative offset from the cursor;
    set_post_unread clamps that to 0 progress rather than reading backwards."""
    client = _client()
    before = await client.list_my_channel_memberships()
    page = await client.get_unread_posts(_ME.id, _PROJECT_X.id, limit_before=1, limit_after=0)
    context_post_id = page["order"][0]

    await client.set_post_unread(_ME.id, context_post_id)

    assert await client.list_my_channel_memberships() == before


async def test_mark_channel_read_fully_catches_up_and_clears_mentions() -> None:
    client = _client()
    await client.mark_channel_read(_ME.id, _AANKOND.id)

    member = next(
        m for m in await client.list_my_channel_memberships() if m.channel_id == _AANKOND.id
    )
    assert member.msg_count == _AANKOND.total_msg_count
    assert member.msg_count_root == _AANKOND.total_msg_count_root
    assert member.mention_count == 0
    assert member.mention_count_root == 0


async def test_mark_channel_read_of_an_unknown_channel_is_a_no_op() -> None:
    client = _client()
    before = await client.list_my_channel_memberships()
    await client.mark_channel_read(_ME.id, "unknown-channelxxxxxxxxxxxx")
    assert await client.list_my_channel_memberships() == before


async def test_mark_thread_read_clears_the_known_thread() -> None:
    client = _client()
    threads, _ = await client.list_unread_threads(_ME.id, _TEAM.id)
    thread_id = threads[0].id

    await client.mark_thread_read(_ME.id, _TEAM.id, thread_id, 123456)

    threads_after, total = await client.list_unread_threads(_ME.id, _TEAM.id)
    # The other thread in the same channel keeps its own cursor: one write
    # clears one ledger.
    assert thread_id not in {t.id for t in threads_after}
    assert total == len(threads) - 1


async def test_mark_thread_read_of_an_unknown_thread_is_a_no_op() -> None:
    client = _client()
    before, _ = await client.list_unread_threads(_ME.id, _TEAM.id)
    await client.mark_thread_read(_ME.id, _TEAM.id, "unknown-threadxxxxxxxxxxxxx", 1)
    after, _ = await client.list_unread_threads(_ME.id, _TEAM.id)
    assert after == before


async def test_the_write_endpoints_carry_the_latency_decorator_too() -> None:
    """_with_latency wraps every coroutine the class defines - a new write
    method that forgot to be async, or was added after the decorator ran,
    would silently skip the loading-state knob."""
    for name in (
        "list_my_channel_memberships",
        "get_unread_posts",
        "list_unread_threads",
        "list_sidebar_categories",
        "set_post_unread",
        "mark_channel_read",
        "mark_thread_read",
        "set_thread_following",
        "set_channel_auto_follow_threads",
        "get_collapsed_threads_setting",
        "get_user_preference",
        "get_team_order",
        "search_posts",
    ):
        fn = getattr(DevMockMattermostClient, name)
        assert fn.__wrapped__ is not None


async def _unfollowed_root(client: DevMockMattermostClient) -> dict:
    page = await client.get_unread_posts(_ME.id, _PROJECT_X.id, limit_before=0, limit_after=5)
    return next(p for p in page["posts"].values() if p.get("reply_count"))


async def test_the_first_unread_post_roots_a_thread_you_do_not_follow() -> None:
    client = _client()
    root = await _unfollowed_root(client)

    assert root["is_following"] is False
    assert root["last_reply_at"] > root["create_at"]

    thread = await client.get_thread(root["id"])
    replies = [p for p in thread["posts"].values() if p["root_id"] == root["id"]]
    assert len(replies) == root["reply_count"]
    assert {p["channel_id"] for p in replies} == {_PROJECT_X.id}


async def test_read_history_holds_a_thread_you_follow() -> None:
    client = _client()
    page = await client.get_unread_posts(_ME.id, _PROJECT_X.id, limit_before=5, limit_after=1)
    followed = [p for p in page["posts"].values() if p.get("is_following")]

    assert len(followed) == 1
    assert followed[0]["create_at"] < min(
        p["create_at"] for p in page["posts"].values() if "nog niet gelezen" in p["message"]
    )
    thread = await client.get_thread(followed[0]["id"])
    assert len(thread["order"]) == followed[0]["reply_count"] + 1


async def test_following_the_unfollowed_thread_round_trips() -> None:
    client = _client()
    root = await _unfollowed_root(client)

    await client.set_thread_following(_ME.id, _TEAM.id, root["id"], following=True)
    assert (await _unfollowed_root(client))["is_following"] is True

    reset_dev_mock_state()
    assert (await _unfollowed_root(client))["is_following"] is False


async def test_auto_follow_updates_the_membership() -> None:
    client = _client()

    await client.set_channel_auto_follow_threads(_ME.id, _PROJECT_X.id, enabled=True)
    members = {m.channel_id: m for m in await client.list_my_channel_memberships()}
    assert members[_PROJECT_X.id].auto_follow_threads is True

    unknown = "unknown-channelxxxxxxxxxxxx"
    await client.set_channel_auto_follow_threads(_ME.id, unknown, enabled=True)
    assert unknown not in {m.channel_id for m in await client.list_my_channel_memberships()}


# --- Cards spread across channels: the channel in a seeded post id -----------


async def test_a_seeded_post_id_is_mattermosts_own_shape_and_names_its_channel() -> None:
    client = _client()
    ids = [seed_post_id(7, c.id) for c in _CHANNELS]

    assert all(_MM_ID.match(pid) for pid in ids)
    assert [(await client.get_post(pid))["channel_id"] for pid in ids] == [c.id for c in _CHANNELS]


async def test_a_seeded_id_with_an_out_of_range_channel_falls_back_to_town_square() -> None:
    known = seed_post_id(7, _DESIGN.id)
    post = await _client().get_post(f"{known[:13]}99{known[15:]}")
    assert post["channel_id"] == TIMELINE_CHANNEL_ID


async def test_the_channel_in_a_seeded_id_does_not_change_the_cards_content() -> None:
    """Or every card seeded into the same channel would show one message."""
    here = await _client().get_post(seed_post_id(42, TIMELINE_CHANNEL_ID))
    there = await _client().get_post(seed_post_id(42, _DESIGN.id))
    other = await _client().get_post(seed_post_id(43, _DESIGN.id))
    assert here["message"] == there["message"]
    assert here["user_id"] == there["user_id"]
    assert other["message"] != there["message"]


async def test_a_non_town_square_channel_window_never_offers_a_neighbour_thread() -> None:
    """Neighbour threads are only ever rooted on Town Square (see
    _timeline_neighbour_thread); offering one from another channel's window
    would 400 on expect_channel_id."""
    page = await _client().get_channel_posts(
        _DESIGN.id, before=_timeline_post_id(_TIMELINE_LEN - 1), per_page=_TIMELINE_LEN
    )
    assert len(page["order"]) == _TIMELINE_LEN - 1
    assert all(p.get("reply_count", 0) == 0 for p in page["posts"].values())


async def test_a_spread_cards_thread_replies_share_its_own_channel() -> None:
    thread = await _client().get_thread(seed_post_id(99, _DESIGN.id))
    assert all(p["channel_id"] == _DESIGN.id for p in thread["posts"].values())


# ------------------------------------------------------------ create_post ----


async def test_a_reply_comes_back_from_get_thread_last_and_in_time_order() -> None:
    client = _client()
    thread = await client.get_thread(_FOREIGN_ANCHOR)
    root_id = thread["order"][0]

    first = await client.create_post(channel_id=TIMELINE_CHANNEL_ID, message="een", root_id=root_id)
    second = await client.create_post(
        channel_id=TIMELINE_CHANNEL_ID, message="twee", root_id=root_id
    )

    refetched = await client.get_thread(_FOREIGN_ANCHOR)
    assert refetched["order"][-2:] == [first.id, second.id]
    assert refetched["posts"][first.id]["message"] == "een"
    assert refetched["posts"][second.id]["root_id"] == root_id


async def test_a_channel_reply_does_not_leak_into_an_unrelated_thread() -> None:
    client = _client()
    await client.create_post(
        channel_id=TIMELINE_CHANNEL_ID, message="elders", root_id="someother-root-idxxxxxxxxxxx"
    )
    thread = await client.get_thread(_FOREIGN_ANCHOR)
    assert "elders" not in [p["message"] for p in thread["posts"].values()]


async def test_a_root_post_comes_back_from_get_unread_posts_in_its_channel() -> None:
    client = _client()
    posted = await client.create_post(channel_id=_PROJECT_X.id, message="nieuw kanaalbericht")

    page = await client.get_unread_posts(_ME.id, _PROJECT_X.id, limit_before=1, limit_after=1)

    assert page["order"][-1] == posted.id
    assert page["posts"][posted.id]["message"] == "nieuw kanaalbericht"


async def test_a_root_post_does_not_leak_into_another_channels_unread_posts() -> None:
    client = _client()
    await client.create_post(channel_id=_PROJECT_X.id, message="niet hier")

    page = await client.get_unread_posts(_ME.id, _DESIGN.id, limit_before=1, limit_after=1)

    assert "niet hier" not in [p["message"] for p in page["posts"].values()]


async def test_get_post_returns_a_created_post_by_id() -> None:
    client = _client()
    posted = await client.create_post(channel_id=_PROJECT_X.id, message="terug te vinden")

    fetched = await client.get_post(posted.id)

    assert fetched["message"] == "terug te vinden"
    assert fetched["channel_id"] == _PROJECT_X.id


async def test_reset_dev_mock_state_forgets_created_posts() -> None:
    client = _client()
    posted = await client.create_post(channel_id=_PROJECT_X.id, message="wordt gewist")

    reset_dev_mock_state()

    page = await client.get_unread_posts(_ME.id, _PROJECT_X.id, limit_before=1, limit_after=1)
    assert posted.id not in page["posts"]


async def test_a_reply_comes_back_from_a_timeline_neighbour_thread_too() -> None:
    """get_thread returns early for these, so a merge written on the other path
    alone made a sent reply come back from one kind of thread and vanish from
    the other - which is what the Postvak's own threads are."""
    from devtools.mattermost_dev import _timeline_post_id

    client = _client()
    root_id = _timeline_post_id(9)
    before = await client.get_thread(root_id)

    posted = await client.create_post(
        channel_id=_CHANNELS[0].id, message="antwoord in een buurdraadje", root_id=root_id
    )

    after = await client.get_thread(root_id)
    assert posted.id not in before["posts"]
    assert after["posts"][posted.id]["message"] == "antwoord in een buurdraadje"
    assert after["order"][-1] == posted.id


# --- Custom emoji ---------------------------------------------------------------


async def test_list_custom_emoji_serves_the_whole_list_by_name() -> None:
    assert await _client().list_custom_emoji() == ["partyparrot", "shipit", "waggle"]
    emoji = await _client().fetch_custom_emoji()
    assert all(_MM_ID.fullmatch(e.id) for e in emoji)


async def test_get_custom_emoji_image_serves_a_png_for_a_known_name() -> None:
    img = await _client().get_custom_emoji_image("partyparrot")
    assert img is not None
    assert img.content_type == "image/png"
    assert img.content.startswith(b"\x89PNG\r\n\x1a\n")


async def test_get_custom_emoji_image_takes_the_cached_id() -> None:
    client = _client()
    await client.list_custom_emoji()
    img = await client.get_custom_emoji_image("shipit")
    assert img is not None
    found = await client.fetch_custom_emoji_by_name("shipit")
    assert found is not None
    assert img.content == found[1].content


async def test_get_custom_emoji_image_of_an_unknown_name_is_none() -> None:
    assert await _client().get_custom_emoji_image("nope") is None
    assert await _client().fetch_custom_emoji_image("nope") is None


async def test_the_first_unread_post_of_a_channel_uses_a_custom_emoji() -> None:
    client = _client()
    first = await client.get_post(_unread_post_id(_PROJECT_X.id, _UNREAD_CUSTOM_EMOJI_POS))
    second = await client.get_post(_unread_post_id(_PROJECT_X.id, _UNREAD_CUSTOM_EMOJI_POS + 1))

    assert first["message"].endswith(" :partyparrot:")
    assert [r["emoji_name"] for r in first["metadata"]["reactions"]] == ["partyparrot"]
    assert ":partyparrot:" not in second["message"]
    assert "partyparrot" not in {r["emoji_name"] for r in second["metadata"].get("reactions", [])}


async def test_custom_status_stays_until_cleared() -> None:
    client = DevMockMattermostClient()
    reset_dev_mock_state()
    assert await client.get_custom_status() is None
    await client.set_custom_status("house", "Thuis")
    assert await client.get_custom_status() == MMCustomStatus("house", "Thuis")
    await client.clear_custom_status()
    assert await client.get_custom_status() is None


async def test_a_channel_without_a_cursor_answers_with_its_own_history() -> None:
    """The channel page and the Postvak have to show the same posts."""
    client = _client()
    page = await client.get_channel_posts(_PROJECT_X.id, per_page=10, collapsed_threads=True)
    unread = await client.get_unread_posts(_ME.id, _PROJECT_X.id, limit_before=0, limit_after=200)

    assert len(page["order"]) == 10
    stamps = [page["posts"][pid]["create_at"] for pid in page["order"]]
    assert stamps == sorted(stamps, reverse=True)
    assert unread["order"]
    assert set(unread["order"]) <= set(page["order"])
    assert all(p["channel_id"] == _PROJECT_X.id for p in page["posts"].values())


async def test_a_channels_history_pages_back_until_it_runs_out() -> None:
    client = _client()
    page = await client.get_channel_posts(_PROJECT_X.id, per_page=50)
    seen = list(page["order"])
    while page.get("prev_post_id"):
        oldest = page["order"][-1]
        page = await client.get_channel_posts(_PROJECT_X.id, before=oldest, per_page=50)
        assert page["order"]
        assert not set(page["order"]) & set(seen)
        seen += page["order"]

    assert len(seen) == len(set(seen)) > 100
    assert "prev_post_id" not in page


async def test_a_channels_history_pages_forward_from_one_of_its_own_posts() -> None:
    client = _client()
    newest = await client.get_channel_posts(_PROJECT_X.id, per_page=3)
    newest_id, middle_id, oldest_id = newest["order"]

    page = await client.get_channel_posts(_PROJECT_X.id, after=oldest_id, per_page=5)

    assert page["order"] == [newest_id, middle_id]
    assert "next_post_id" not in page


async def test_a_history_page_names_the_post_after_its_newest() -> None:
    client = _client()
    newest = await client.get_channel_posts(_PROJECT_X.id, per_page=4)
    fourth, third, second, first = newest["order"]
    assert "next_post_id" not in newest

    before = await client.get_channel_posts(_PROJECT_X.id, before=third, per_page=1)
    assert (before["order"], before["next_post_id"]) == ([second], third)

    after = await client.get_channel_posts(_PROJECT_X.id, after=first, per_page=2)
    assert (after["order"], after["next_post_id"]) == ([third, second], fourth)

    rest = await client.get_channel_posts(_PROJECT_X.id, after=first, per_page=3)
    assert "next_post_id" not in rest


async def test_a_post_written_here_ends_the_channels_history() -> None:
    client = _client()
    root = await client.create_post(channel_id=_PROJECT_X.id, message="nieuw")
    await client.create_post(channel_id=_PROJECT_X.id, message="antwoord", root_id=root.id)

    page = await client.get_channel_posts(_PROJECT_X.id, per_page=2)

    assert page["order"][0] == root.id
    assert all(not p["root_id"] for p in page["posts"].values())


async def test_a_channels_history_stays_newest_first_after_reading_it() -> None:
    """Reading moves the cursor, and the synthetic posts with it, to now."""
    client = _client()
    posted = await client.create_post(channel_id=_PROJECT_X.id, message="nieuw")
    await client.mark_channel_read(_ME.id, _PROJECT_X.id)
    # Half an hour of synthetic posts now postdates the written one.
    _created_posts[posted.id]["create_at"] -= 30 * 60_000

    page = await client.get_channel_posts(_PROJECT_X.id, per_page=200)

    stamps = [page["posts"][pid]["create_at"] for pid in page["order"]]
    assert stamps == sorted(stamps, reverse=True)
    assert 0 < page["order"].index(posted.id) < len(page["order"]) - 1


# --- A card's own post in its channel ----------------------------------------


async def _window_ids(client: DevMockMattermostClient, channel_id: str, post_id: str) -> list[str]:
    before = await client.get_channel_posts(channel_id, before=post_id, per_page=3)
    after = await client.get_channel_posts(channel_id, after=post_id, per_page=3)
    return [*reversed(before["order"]), post_id, *reversed(after["order"])]


async def test_a_seeded_card_keeps_its_neighbours_when_it_is_answered() -> None:
    client = _client()
    post_id = seed_post_id(42, _PROJECT_X.id)
    window = await _window_ids(client, _PROJECT_X.id, post_id)

    await client.create_post(channel_id=_PROJECT_X.id, message="Antwoord", root_id=post_id)

    assert await _window_ids(client, _PROJECT_X.id, post_id) == window
    history = (await client.get_channel_posts(_PROJECT_X.id, per_page=500))["order"]
    assert set(window) <= set(history)


@pytest.mark.parametrize(
    "post_id",
    [
        seed_post_id(42, TIMELINE_CHANNEL_ID),
        variant_post_id("root-one"),
        variant_post_id("no-thread"),
        _timeline_post_id(3),
        _timeline_post_id(_THREAD_ROOT_INDEX),
    ],
)
async def test_an_answered_card_is_in_its_channel_with_its_count(post_id: str) -> None:
    client = _client()
    answer = await client.create_post(
        channel_id=TIMELINE_CHANNEL_ID, message="Antwoord", root_id=post_id
    )

    page = await client.get_channel_posts(TIMELINE_CHANNEL_ID, per_page=500)
    thread = await client.get_thread(post_id)

    assert page["order"].count(post_id) == 1
    assert page["posts"][post_id]["reply_count"] == len(thread["order"]) - 1
    assert page["posts"][post_id]["last_reply_at"] == answer.create_at_ms
    assert thread["order"][-1] == answer.id


async def test_an_answered_history_post_is_not_doubled() -> None:
    client = _client()
    history = (await client.get_channel_posts(_PROJECT_X.id, per_page=500))["order"]
    for root_id in history:
        await client.create_post(channel_id=_PROJECT_X.id, message="Antwoord", root_id=root_id)

    page = await client.get_channel_posts(_PROJECT_X.id, per_page=500)

    assert page["order"] == history
