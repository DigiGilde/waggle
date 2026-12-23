"""Extended tests for waggle.integrations.mattermost.

Covers branches and helpers not exercised by test_mattermost_client.py:
- verify_token (success / 401 / 5xx)
- list_flagged_post_ids (filter by category / 401)
- get_posts_bulk (empty input, dict / list / unexpected payload, 401)
- get_thread (success, non-dict payload, 401)
- get_users_by_ids (empty input, list/non-list payload, 401, skip non-dict items, missing/empty id)
- get_channel (success + cache hit / cache miss after expiry)
- get_team_slug / get_team_display_name (empty team_id, success + cache, expired cache)
- get_user_short (success + cache, fallback display_name)
- get_my_first_team_slug (empty / first team, cache, 401)
- upload_file (413 with non-JSON body, generic >=400)
- create_post / add_reaction / remove_reaction (>=400 paths)
- build_permalink (with/without team)
- classify_kind / _extract_files (image/pdf/other, malformed inputs)
"""

from __future__ import annotations

import httpx
import pytest

from waggle.integrations.mattermost import (
    MattermostClient,
    MattermostError,
    MattermostTokenInvalidError,
    MMFile,
    _extract_files,
    classify_kind,
)


def _make_client(handler) -> MattermostClient:
    transport = httpx.MockTransport(handler)
    return MattermostClient("https://mm.example.org/api/v4", "tok", transport=transport)


# --------------------------------------------------------------------------- #
# verify_token
# --------------------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_verify_token_returns_user_with_full_name() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/v4/users/me"
        return httpx.Response(
            200,
            json={
                "id": "u1",
                "username": "alice",
                "first_name": "Alice",
                "last_name": "Adams",
            },
        )

    client = _make_client(handler)
    user = await client.verify_token()
    assert user.id == "u1"
    assert user.username == "alice"
    assert user.display_name == "Alice Adams"


@pytest.mark.asyncio
async def test_verify_token_falls_back_to_username_when_names_empty() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"id": "u1", "username": "bob"})

    client = _make_client(handler)
    user = await client.verify_token()
    assert user.display_name == "bob"


@pytest.mark.asyncio
async def test_verify_token_raises_on_401() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={})

    client = _make_client(handler)
    with pytest.raises(MattermostTokenInvalidError):
        await client.verify_token()


@pytest.mark.asyncio
async def test_verify_token_raises_on_500() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, json={})

    client = _make_client(handler)
    with pytest.raises(httpx.HTTPStatusError):
        await client.verify_token()


# --------------------------------------------------------------------------- #
# list_flagged_post_ids
# --------------------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_list_flagged_post_ids_filters_by_category() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/v4/users/u1/preferences/flagged_post"
        return httpx.Response(
            200,
            json=[
                {"category": "flagged_post", "name": "p1"},
                {"category": "other", "name": "p2"},
                {"category": "flagged_post", "name": "p3"},
            ],
        )

    client = _make_client(handler)
    ids = await client.list_flagged_post_ids("u1")
    assert ids == ["p1", "p3"]


@pytest.mark.asyncio
async def test_list_flagged_post_ids_handles_null_body() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        # The MM server can return `null` when the user has zero preferences.
        return httpx.Response(200, content=b"null", headers={"content-type": "application/json"})

    client = _make_client(handler)
    assert await client.list_flagged_post_ids("u1") == []


@pytest.mark.asyncio
async def test_list_flagged_post_ids_raises_on_401() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={})

    client = _make_client(handler)
    with pytest.raises(MattermostTokenInvalidError):
        await client.list_flagged_post_ids("u1")


# --------------------------------------------------------------------------- #
# get_posts_bulk
# --------------------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_get_posts_bulk_empty_short_circuits() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        raise AssertionError("HTTP must not be called when post_ids is empty")

    client = _make_client(handler)
    assert await client.get_posts_bulk([]) == {}


@pytest.mark.asyncio
async def test_get_posts_bulk_supports_flat_list_payload() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json=[
                {
                    "id": "p1",
                    "channel_id": "c1",
                    "user_id": "u1",
                    "message": "hi",
                    "create_at": 1,
                    "root_id": "",
                }
            ],
        )

    client = _make_client(handler)
    posts = await client.get_posts_bulk(["p1"])
    assert "p1" in posts
    assert posts["p1"].message == "hi"


@pytest.mark.asyncio
async def test_get_posts_bulk_unexpected_payload_returns_empty() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        # Neither dict nor list — exercises the `iterable = []` fallback.
        return httpx.Response(200, json="oops")

    client = _make_client(handler)
    assert await client.get_posts_bulk(["p1"]) == {}


@pytest.mark.asyncio
async def test_get_posts_bulk_dict_with_no_posts_key() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"order": []})

    client = _make_client(handler)
    assert await client.get_posts_bulk(["p1"]) == {}


@pytest.mark.asyncio
async def test_get_posts_bulk_raises_on_401() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={})

    client = _make_client(handler)
    with pytest.raises(MattermostTokenInvalidError):
        await client.get_posts_bulk(["p1"])


@pytest.mark.asyncio
async def test_get_posts_bulk_extracts_files_and_reply_count() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "order": ["p1"],
                "posts": {
                    "p1": {
                        "id": "p1",
                        "channel_id": "c1",
                        "user_id": "u1",
                        "message": "msg",
                        "create_at": 1,
                        "root_id": "",
                        "reply_count": 3,
                        "metadata": {
                            "files": [
                                {
                                    "id": "f1",
                                    "name": "pic.png",
                                    "mime_type": "image/png",
                                    "width": 10,
                                    "height": 20,
                                    "size": 30,
                                }
                            ]
                        },
                    }
                },
            },
        )

    client = _make_client(handler)
    posts = await client.get_posts_bulk(["p1"])
    p = posts["p1"]
    assert p.reply_count == 3
    assert len(p.files) == 1
    assert p.files[0].kind == "image"


# --------------------------------------------------------------------------- #
# get_thread
# --------------------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_get_thread_returns_full_payload() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/v4/posts/p1/thread"
        return httpx.Response(200, json={"order": ["p1"], "posts": {"p1": {}}})

    client = _make_client(handler)
    data = await client.get_thread("p1")
    assert data == {"order": ["p1"], "posts": {"p1": {}}}


@pytest.mark.asyncio
async def test_get_thread_returns_empty_skeleton_for_non_dict() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=[1, 2, 3])

    client = _make_client(handler)
    data = await client.get_thread("p1")
    assert data == {"order": [], "posts": {}}


@pytest.mark.asyncio
async def test_get_thread_returns_empty_skeleton_for_empty_list_body() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=[])

    client = _make_client(handler)
    data = await client.get_thread("p1")
    assert data == {"order": [], "posts": {}}


@pytest.mark.asyncio
async def test_get_thread_raises_on_401() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={})

    client = _make_client(handler)
    with pytest.raises(MattermostTokenInvalidError):
        await client.get_thread("p1")


# --------------------------------------------------------------------------- #
# get_users_by_ids
# --------------------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_get_users_by_ids_empty_short_circuits() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        raise AssertionError("must not call HTTP when input is empty")

    client = _make_client(handler)
    assert await client.get_users_by_ids([]) == {}


@pytest.mark.asyncio
async def test_get_users_by_ids_returns_mapping_skips_invalid() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/v4/users/ids"
        return httpx.Response(
            200,
            json=[
                {"id": "u1", "username": "alice"},
                "not-a-dict",
                {"id": "", "username": "ghost"},
                {"id": 123, "username": "wrong-type"},
                {"username": "no-id"},
                {"id": "u2", "username": "bob"},
            ],
        )

    client = _make_client(handler)
    out = await client.get_users_by_ids(["u1", "u2"])
    assert set(out) == {"u1", "u2"}


@pytest.mark.asyncio
async def test_get_users_by_ids_returns_empty_when_payload_not_list() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"unexpected": True})

    client = _make_client(handler)
    assert await client.get_users_by_ids(["u1"]) == {}


@pytest.mark.asyncio
async def test_get_users_by_ids_raises_on_401() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={})

    client = _make_client(handler)
    with pytest.raises(MattermostTokenInvalidError):
        await client.get_users_by_ids(["u1"])


# --------------------------------------------------------------------------- #
# get_channel + cache
# --------------------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_get_channel_caches_result() -> None:
    calls = {"n": 0}

    async def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        return httpx.Response(
            200,
            json={
                "id": "c1",
                "name": "general",
                "display_name": "General",
                "team_id": "t1",
                "type": "O",
            },
        )

    client = _make_client(handler)
    a = await client.get_channel("c1")
    b = await client.get_channel("c1")
    assert calls["n"] == 1  # second call hit the cache
    assert a is b
    assert a.name == "general"


@pytest.mark.asyncio
async def test_get_channel_says_whether_the_channel_is_archived() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        archived = request.url.path.endswith("/channels/gone")
        return httpx.Response(
            200,
            json={
                "id": request.url.path.rsplit("/", 1)[-1],
                "name": "general",
                "display_name": "General",
                "team_id": "t1",
                "type": "O",
                "delete_at": 1_798_014_665_122 if archived else 0,
            },
        )

    client = _make_client(handler)

    assert (await client.get_channel("gone")).archived is True
    assert (await client.get_channel("here")).archived is False


def _listing_handler(seen: list[str]):
    """Lists `gone` only on request, and describes no channel by id."""

    def row(cid: str, delete_at: int) -> dict[str, object]:
        return {"id": cid, "name": cid, "display_name": cid.upper(), "delete_at": delete_at}

    async def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.url.raw_path.decode().removeprefix("/api/v4"))
        if request.url.path.endswith("/users/me/channels"):
            archived = [row("gone", 1_798_014_665_122)] if request.url.query else []
            return httpx.Response(200, json=[row("here", 0), *archived])
        return httpx.Response(403)

    return handler


@pytest.mark.asyncio
async def test_channel_labels_include_archived_channels_on_request() -> None:
    seen: list[str] = []

    got = await _make_client(_listing_handler(seen)).get_channels_with_team_names(
        ["here", "gone"], include_archived=True
    )

    assert {cid: channel.archived for cid, (channel, _) in got.items()} == {
        "here": False,
        "gone": True,
    }
    assert seen == ["/users/me/channels?include_deleted=true"]


@pytest.mark.asyncio
async def test_channel_labels_leave_archived_channels_to_the_lookup_by_id() -> None:
    seen: list[str] = []

    got = await _make_client(_listing_handler(seen)).get_channels_with_team_names(["here", "gone"])

    assert set(got) == {"here"}
    assert seen == ["/users/me/channels", "/channels/gone"]


@pytest.mark.asyncio
async def test_a_listing_without_archived_channels_does_not_hide_them_later() -> None:
    client = _make_client(_listing_handler([]))
    await client.get_channels_with_team_names(["here", "gone"])

    got = await client.get_channels_with_team_names(["here", "gone"], include_archived=True)

    assert {cid: channel.archived for cid, (channel, _) in got.items()} == {
        "here": False,
        "gone": True,
    }
    # Served from the cache now, by a caller that did not ask for archived ones.
    again = await client.get_channels_with_team_names(["gone"])
    assert again["gone"][0].archived is True


@pytest.mark.asyncio
async def test_get_channel_cache_does_not_cross_accounts() -> None:
    """A private channel's display_name and slug are withheld from non-members,
    so a second account must not read them out of the first one's cache entry."""
    calls = {"n": 0}

    async def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        return httpx.Response(
            200,
            json={
                "id": "c1",
                "name": "secret-hr",
                "display_name": "Secret HR",
                "team_id": "t1",
                "type": "P",
            },
        )

    transport = httpx.MockTransport(handler)
    base = "https://mm.example.org/api/v4"
    await MattermostClient(base, "tok-a", transport=transport).get_channel("c1")
    await MattermostClient(base, "tok-b", transport=transport).get_channel("c1")
    assert calls["n"] == 2


@pytest.mark.asyncio
async def test_get_team_cache_does_not_cross_accounts() -> None:
    calls = {"n": 0}

    async def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        return httpx.Response(
            200, json={"id": "t1", "name": "team-one", "display_name": "Team One"}
        )

    transport = httpx.MockTransport(handler)
    base = "https://mm.example.org/api/v4"
    await MattermostClient(base, "tok-a", transport=transport).get_team_display_name("t1")
    await MattermostClient(base, "tok-b", transport=transport).get_team_display_name("t1")
    assert calls["n"] == 2


@pytest.mark.asyncio
async def test_get_channel_raises_token_invalid_on_401() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"message": "unauthorized"})

    with pytest.raises(MattermostTokenInvalidError):
        await _make_client(handler).get_channel("c1")


@pytest.mark.asyncio
async def test_get_channel_raises_on_500() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, json={})

    with pytest.raises(httpx.HTTPStatusError):
        await _make_client(handler).get_channel("c1")


@pytest.mark.asyncio
async def test_get_channel_refreshes_when_cache_expired() -> None:
    calls = {"n": 0}

    async def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        return httpx.Response(
            200,
            json={
                "id": "c1",
                "name": f"general-{calls['n']}",
                "display_name": "G",
                "team_id": "t1",
                "type": "P",
            },
        )

    client = _make_client(handler)
    await client.get_channel("c1", ttl=0)  # ttl=0 means always expired
    await client.get_channel("c1", ttl=0)
    assert calls["n"] == 2


# --------------------------------------------------------------------------- #
# get_team_slug / get_team_display_name + cache
# --------------------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_get_team_slug_returns_empty_when_team_id_empty() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        raise AssertionError("must not hit HTTP when team_id is empty")

    client = _make_client(handler)
    assert await client.get_team_slug("") == ""
    assert await client.get_team_display_name("") == ""


@pytest.mark.asyncio
async def test_get_team_slug_and_display_name_share_one_fetch() -> None:
    calls = {"n": 0}

    async def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        return httpx.Response(
            200, json={"id": "t1", "name": "digitale-overheid", "display_name": "Digitale Overheid"}
        )

    client = _make_client(handler)
    assert await client.get_team_slug("t1") == "digitale-overheid"
    assert await client.get_team_display_name("t1") == "Digitale Overheid"
    assert calls["n"] == 1


@pytest.mark.asyncio
async def test_get_team_slug_refreshes_when_expired() -> None:
    calls = {"n": 0}

    async def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        return httpx.Response(200, json={"id": "t1", "name": "engineering"})

    client = _make_client(handler)
    await client.get_team_slug("t1", ttl=0)
    await client.get_team_slug("t1", ttl=0)
    assert calls["n"] == 2


# --------------------------------------------------------------------------- #
# get_user_short + cache
# --------------------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_get_user_short_caches_and_builds_display_name() -> None:
    calls = {"n": 0}

    async def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        return httpx.Response(
            200,
            json={
                "id": "u1",
                "username": "alice",
                "first_name": "Alice",
                "last_name": "Adams",
            },
        )

    client = _make_client(handler)
    a = await client.get_user_short("u1")
    b = await client.get_user_short("u1")
    assert calls["n"] == 1
    assert a is b
    assert a.display_name == "Alice Adams"


@pytest.mark.asyncio
async def test_get_user_short_falls_back_to_username() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"id": "u1", "username": "carol"})

    client = _make_client(handler)
    user = await client.get_user_short("u1")
    assert user.display_name == "carol"


@pytest.mark.asyncio
async def test_get_user_short_prefers_a_nickname_over_the_username() -> None:
    """This derivation is the one that gets persisted: sync_service stores it as
    a card's author_display_name, so it has to agree with the thread view."""

    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "id": "u1",
                "username": "nick",
                "first_name": "",
                "last_name": "",
                "nickname": "Nikkie",
            },
        )

    client = _make_client(handler)
    user = await client.get_user_short("u1")
    assert user.display_name == "Nikkie"


@pytest.mark.asyncio
async def test_get_user_short_refreshes_when_expired() -> None:
    calls = {"n": 0}

    async def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        return httpx.Response(200, json={"id": "u1", "username": "alice"})

    client = _make_client(handler)
    await client.get_user_short("u1", ttl=0)
    await client.get_user_short("u1", ttl=0)
    assert calls["n"] == 2


# --------------------------------------------------------------------------- #
# get_my_first_team_slug
# --------------------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_get_my_first_team_slug_returns_first_and_caches() -> None:
    calls = {"n": 0}

    async def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        return httpx.Response(
            200,
            json=[
                {"id": "t1", "name": "engineering"},
                {"id": "t2", "name": "sales"},
            ],
        )

    client = _make_client(handler)
    a = await client.get_my_first_team_slug()
    b = await client.get_my_first_team_slug()
    assert a == "engineering"
    assert b == "engineering"
    assert calls["n"] == 1


@pytest.mark.asyncio
async def test_get_my_first_team_slug_returns_empty_when_no_teams() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=[])

    client = _make_client(handler)
    assert await client.get_my_first_team_slug() == ""


@pytest.mark.asyncio
async def test_get_my_first_team_slug_refreshes_on_expiry() -> None:
    calls = {"n": 0}

    async def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        return httpx.Response(200, json=[{"id": "t1", "name": f"team-{calls['n']}"}])

    client = _make_client(handler)
    a = await client.get_my_first_team_slug(ttl=0)
    b = await client.get_my_first_team_slug(ttl=0)
    assert a == "team-1"
    assert b == "team-2"


@pytest.mark.asyncio
async def test_get_my_first_team_slug_handles_null_body() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=b"null", headers={"content-type": "application/json"})

    client = _make_client(handler)
    assert await client.get_my_first_team_slug() == ""


@pytest.mark.asyncio
async def test_get_my_first_team_slug_raises_on_401() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={})

    client = _make_client(handler)
    with pytest.raises(MattermostTokenInvalidError):
        await client.get_my_first_team_slug()


# --------------------------------------------------------------------------- #
# upload_file edge cases
# --------------------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_upload_file_413_with_non_json_body_uses_default_message() -> None:
    """When MM returns 413 with a body that isn't JSON, fall back to a default."""

    async def handler(request: httpx.Request) -> httpx.Response:
        # Plain text -> r.json() raises -> the except branch fires.
        return httpx.Response(413, text="payload too large")

    from waggle.integrations.mattermost import MattermostFileTooLargeError

    client = _make_client(handler)
    with pytest.raises(MattermostFileTooLargeError) as exc:
        await client.upload_file(channel_id="c", filename="x.bin", content=b"x")
    assert "file too large" in str(exc.value)


@pytest.mark.asyncio
async def test_upload_file_500_raises_generic_error() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, json={"message": "boom"})

    client = _make_client(handler)
    with pytest.raises(MattermostError) as exc:
        await client.upload_file(channel_id="c", filename="x.bin", content=b"x")
    msg = str(exc.value)
    assert "HTTP 500" in msg
    # Don't leak server-side detail.
    assert "boom" not in msg


# --------------------------------------------------------------------------- #
# create_post error path
# --------------------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_create_post_raises_on_500_without_leaking_body() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, json={"message": "kaboom"})

    client = _make_client(handler)
    with pytest.raises(MattermostError) as exc:
        await client.create_post(channel_id="c", message="hi")
    msg = str(exc.value)
    assert "create_post failed" in msg
    assert "kaboom" not in msg


# --------------------------------------------------------------------------- #
# add_reaction error paths
# --------------------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_add_reaction_raises_on_401() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={})

    client = _make_client(handler)
    with pytest.raises(MattermostTokenInvalidError):
        await client.add_reaction(user_id="u", post_id="p", emoji_name="x")


@pytest.mark.asyncio
async def test_add_reaction_raises_on_500() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, json={})

    client = _make_client(handler)
    with pytest.raises(MattermostError) as exc:
        await client.add_reaction(user_id="u", post_id="p", emoji_name="x")
    assert "add_reaction failed" in str(exc.value)


# --------------------------------------------------------------------------- #
# remove_reaction error paths
# --------------------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_remove_reaction_raises_on_401() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={})

    client = _make_client(handler)
    with pytest.raises(MattermostTokenInvalidError):
        await client.remove_reaction(user_id="u", post_id="p", emoji_name="x")


@pytest.mark.asyncio
async def test_remove_reaction_raises_on_500() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, json={})

    client = _make_client(handler)
    with pytest.raises(MattermostError) as exc:
        await client.remove_reaction(user_id="u", post_id="p", emoji_name="x")
    assert "remove_reaction failed" in str(exc.value)


@pytest.mark.asyncio
async def test_remove_reaction_accepts_204() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(204)

    client = _make_client(handler)
    # Must not raise.
    await client.remove_reaction(user_id="u", post_id="p", emoji_name="x")


# --------------------------------------------------------------------------- #
# build_permalink
# --------------------------------------------------------------------------- #


def test_build_permalink_strips_api_v4_and_uses_team() -> None:
    transport = httpx.MockTransport(lambda r: httpx.Response(500))
    client = MattermostClient("https://mm.example.org/api/v4", "tok", transport=transport)
    assert client.build_permalink("eng", "p1") == "https://mm.example.org/eng/pl/p1"


def test_build_permalink_without_team_goes_through_the_redirect_route() -> None:
    """A DM and a group message have no team slug. `/pl/{id}` is not a route:
    the web client reads the first segment as a team name and lands on
    `/error?type=team_not_found`. `/_redirect/pl/{id}` is the one MM added for
    this case, and it resolves the post itself."""
    transport = httpx.MockTransport(lambda r: httpx.Response(500))
    client = MattermostClient("https://mm.example.org/api/v4", "tok", transport=transport)
    assert client.build_permalink("", "p1") == "https://mm.example.org/_redirect/pl/p1"


def test_build_permalink_when_base_url_has_no_api_suffix() -> None:
    transport = httpx.MockTransport(lambda r: httpx.Response(500))
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)
    # `/api/v4` is absent so removesuffix is a no-op; team route should still build.
    assert client.build_permalink("eng", "p1") == "https://mm.example.org/eng/pl/p1"


# --------------------------------------------------------------------------- #
# classify_kind / _extract_files
# --------------------------------------------------------------------------- #


def test_classify_kind_pdf() -> None:
    assert classify_kind("application/pdf") == "pdf"


def test_classify_kind_image() -> None:
    assert classify_kind("image/png") == "image"


def test_classify_kind_other() -> None:
    assert classify_kind("application/zip") == "other"


def test_classify_kind_empty() -> None:
    assert classify_kind("") == "other"


def test_extract_files_no_metadata() -> None:
    assert _extract_files({}) == []


def test_extract_files_files_not_a_list() -> None:
    assert _extract_files({"metadata": {"files": "oops"}}) == []


def test_extract_files_skips_non_dict_entries() -> None:
    out = _extract_files({"metadata": {"files": ["x", 42, None]}})
    assert out == []


def test_extract_files_skips_entries_without_id() -> None:
    out = _extract_files(
        {
            "metadata": {
                "files": [
                    {"name": "no-id.png", "mime_type": "image/png"},
                    {"id": "", "name": "empty.png", "mime_type": "image/png"},
                    {"id": 123, "name": "wrong-type.png", "mime_type": "image/png"},
                ]
            }
        }
    )
    assert out == []


def test_extract_files_keeps_valid_entry_and_classifies() -> None:
    out = _extract_files(
        {
            "metadata": {
                "files": [
                    {
                        "id": "f1",
                        "name": "doc.pdf",
                        "mime_type": "application/pdf",
                        "size": 100,
                        "width": "ignored-string",  # not int -> dropped to None
                        "height": 30,
                    }
                ]
            }
        }
    )
    assert len(out) == 1
    f = out[0]
    assert isinstance(f, MMFile)
    assert f.kind == "pdf"
    assert f.width is None  # non-int dropped
    assert f.height == 30
    assert f.size == 100


def test_extract_files_handles_missing_mime_type() -> None:
    out = _extract_files({"metadata": {"files": [{"id": "f1", "name": "x.bin"}]}})
    assert len(out) == 1
    assert out[0].mime_type == ""
    assert out[0].kind == "other"


def test_extract_files_coerces_non_string_name_and_mime_type() -> None:
    """classify_kind calls .startswith, so a non-string mime must not reach it."""
    out = _extract_files({"metadata": {"files": [{"id": "f1", "name": 7, "mime_type": 42}]}})
    assert len(out) == 1
    assert out[0].name == ""
    assert out[0].mime_type == ""
    assert out[0].kind == "other"


def test_extract_files_returns_empty_for_non_dict_metadata() -> None:
    assert _extract_files({"metadata": ["nope"]}) == []
    assert _extract_files({"metadata": "nope"}) == []


# --------------------------------------------------------------------------- #
# resolve_usernames
# --------------------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_resolve_usernames_members_then_usernames_fallback() -> None:
    calls: list[str] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "GET" and request.url.path.endswith("/users"):
            calls.append("members")
            assert request.url.params.get("in_channel") == "chan-1"
            # alice is requested; dave is a member but not requested.
            return httpx.Response(
                200,
                json=[
                    {
                        "id": "u-1",
                        "username": "alice",
                        "position": "Senior Engineer",
                        "last_picture_update": 1700000000000,
                    },
                    {"id": "u-9", "username": "dave"},
                ],
            )
        if request.method == "POST" and request.url.path.endswith("/users/usernames"):
            import json as _json

            names = _json.loads(request.content)
            calls.append(f"usernames:{','.join(names)}")
            # bob is not a channel member; ghost does not exist; an
            # unrequested user in the reply is ignored.
            return httpx.Response(
                200,
                json=[
                    {"id": "u-x", "username": "bobby"},
                    {"id": "u-2", "username": "Annemarie.van-Alphen"},
                ],
            )
        raise AssertionError(f"unexpected {request.method} {request.url.path}")

    client = _make_client(handler)
    out = await client.resolve_usernames("chan-1", ["ALICE", "annemarie.van-alphen", "ghost"])

    assert set(out) == {"alice", "annemarie.van-alphen"}
    assert out["alice"].id == "u-1"
    assert out["alice"].position == "Senior Engineer"
    assert out["alice"].last_picture_update == 1700000000000
    assert out["annemarie.van-alphen"].id == "u-2"
    assert out["annemarie.van-alphen"].position == ""
    # One members fetch, then one lookup for only the names not on that page.
    assert calls == ["members", "usernames:annemarie.van-alphen,ghost"]


@pytest.mark.asyncio
async def test_resolve_usernames_all_members_skips_usernames_lookup() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        assert request.method == "GET", "no /users/usernames call expected"
        return httpx.Response(200, json=[{"id": "u-1", "username": "alice"}])

    client = _make_client(handler)
    out = await client.resolve_usernames("chan-1", ["alice"])
    assert set(out) == {"alice"}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("status", "exc"), [(401, MattermostTokenInvalidError), (500, MattermostError)]
)
async def test_resolve_usernames_lookup_errors(status: int, exc: type[Exception]) -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "GET":
            return httpx.Response(200, json=[])
        return httpx.Response(status, text="internal detail")

    client = _make_client(handler)
    with pytest.raises(exc) as info:
        await client.resolve_usernames("chan-1", ["bob"])
    assert "internal detail" not in str(info.value)


@pytest.mark.asyncio
async def test_resolve_usernames_empty_returns_empty_no_calls() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        raise AssertionError("no MM call expected for empty input")

    client = _make_client(handler)
    assert await client.resolve_usernames("chan-1", []) == {}
