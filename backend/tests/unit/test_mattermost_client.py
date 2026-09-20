import json

import httpx
import pytest

from waggle.integrations.mattermost import (
    MattermostClient,
    MattermostError,
    MattermostTokenInvalidError,
    MMUserAutocomplete,
)


@pytest.mark.asyncio
async def test_upload_file_returns_file_info():
    captured: dict = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        captured["method"] = request.method
        captured["url"] = str(request.url)
        captured["auth"] = request.headers.get("authorization")
        # multipart contains both channel_id field and files field
        captured["body"] = (await request.aread()).decode("latin-1", errors="replace")
        return httpx.Response(
            201,
            json={
                "file_infos": [
                    {
                        "id": "file-abc",
                        "name": "note.png",
                        "mime_type": "image/png",
                        "size": 1234,
                    }
                ],
                "client_ids": [],
            },
        )

    transport = httpx.MockTransport(handler)
    client = MattermostClient("https://mm.example.org", "tok-xyz", transport=transport)

    result = await client.upload_file(
        channel_id="chan-1", filename="note.png", content=b"\x89PNG..."
    )

    assert captured["method"] == "POST"
    assert captured["url"].endswith("/files")
    assert captured["auth"] == "Bearer tok-xyz"
    assert "chan-1" in captured["body"]
    assert "note.png" in captured["body"]
    assert result.id == "file-abc"
    assert result.name == "note.png"
    assert result.mime_type == "image/png"
    assert result.size == 1234


@pytest.mark.asyncio
async def test_upload_file_raises_on_413():
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(413, json={"message": "file too large"})

    transport = httpx.MockTransport(handler)
    client = MattermostClient("https://mm.example.org", "tok-xyz", transport=transport)

    with pytest.raises(MattermostError) as exc:
        await client.upload_file(channel_id="c", filename="big.zip", content=b"x" * 10)
    assert "too large" in str(exc.value).lower() or "413" in str(exc.value)


@pytest.mark.asyncio
async def test_upload_file_raises_on_401():
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"message": "unauthorized"})

    transport = httpx.MockTransport(handler)
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)

    with pytest.raises(MattermostTokenInvalidError):
        await client.upload_file(channel_id="c", filename="x.png", content=b"x")


@pytest.mark.asyncio
async def test_upload_file_raises_on_empty_file_infos():
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(201, json={"file_infos": [], "client_ids": []})

    transport = httpx.MockTransport(handler)
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)

    with pytest.raises(MattermostError, match="missing file_infos"):
        await client.upload_file(channel_id="c", filename="x.png", content=b"x")


@pytest.mark.asyncio
async def test_create_post_minimal():
    captured: dict = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        captured["method"] = request.method
        captured["url"] = str(request.url)
        import json as _json

        captured["body"] = _json.loads(await request.aread())
        return httpx.Response(
            201,
            json={
                "id": "post-new",
                "channel_id": "chan-1",
                "user_id": "u-1",
                "message": "hallo",
                "create_at": 1700000000000,
                "root_id": "",
            },
        )

    transport = httpx.MockTransport(handler)
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)

    result = await client.create_post(channel_id="chan-1", message="hallo")

    assert captured["method"] == "POST"
    assert captured["url"].endswith("/posts")
    assert captured["body"] == {"channel_id": "chan-1", "message": "hallo"}
    assert result.id == "post-new"
    assert result.message == "hallo"


@pytest.mark.asyncio
async def test_create_post_with_root_and_files():
    captured_body: dict = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        import json as _json

        captured_body.update(_json.loads(await request.aread()))
        return httpx.Response(
            201,
            json={
                "id": "post-2",
                "channel_id": "chan-1",
                "user_id": "u-1",
                "message": "with attachment",
                "create_at": 1700000000000,
                "root_id": "root-1",
                "file_ids": ["f1", "f2"],
            },
        )

    transport = httpx.MockTransport(handler)
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)

    await client.create_post(
        channel_id="chan-1",
        message="with attachment",
        root_id="root-1",
        file_ids=["f1", "f2"],
    )

    assert captured_body == {
        "channel_id": "chan-1",
        "message": "with attachment",
        "root_id": "root-1",
        "file_ids": ["f1", "f2"],
    }


@pytest.mark.asyncio
async def test_create_post_rejects_more_than_10_file_ids():
    transport = httpx.MockTransport(lambda r: httpx.Response(500))
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)
    with pytest.raises(ValueError, match="max 10"):
        await client.create_post(
            channel_id="c",
            message="x",
            file_ids=["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k"],
        )


@pytest.mark.asyncio
async def test_create_post_raises_on_401():
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"message": "unauthorized"})

    transport = httpx.MockTransport(handler)
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)
    with pytest.raises(MattermostTokenInvalidError):
        await client.create_post(channel_id="c", message="x")


@pytest.mark.asyncio
async def test_add_reaction_sends_payload():
    captured_body = {}

    async def handler(request):
        import json as _json

        captured_body.update(_json.loads(await request.aread()))
        return httpx.Response(
            201,
            json={"user_id": "u-1", "post_id": "p-1", "emoji_name": "thumbsup", "create_at": 1},
        )

    transport = httpx.MockTransport(handler)
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)
    await client.add_reaction(user_id="u-1", post_id="p-1", emoji_name="thumbsup")
    assert captured_body == {
        "user_id": "u-1",
        "post_id": "p-1",
        "emoji_name": "thumbsup",
    }


@pytest.mark.asyncio
async def test_remove_reaction_hits_delete_path():
    captured = {}

    async def handler(request):
        captured["method"] = request.method
        captured["path"] = request.url.path
        return httpx.Response(200, json={"status": "OK"})

    transport = httpx.MockTransport(handler)
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)
    await client.remove_reaction(user_id="u-1", post_id="p-1", emoji_name="thumbsup")
    assert captured["method"] == "DELETE"
    assert captured["path"] == "/users/u-1/posts/p-1/reactions/thumbsup"


@pytest.mark.asyncio
async def test_unsave_post_treats_404_as_success():
    """MM returns 404 on preferences/delete when the preference doesn't exist
    (user unsaved externally). That's the target state — treat as success."""

    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(404, json={"message": "preference not found"})

    transport = httpx.MockTransport(handler)
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)
    # Should NOT raise.
    await client.unsave_post("u-1", "post-1")


@pytest.mark.asyncio
async def test_unsave_post_still_raises_on_500():
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, json={"message": "server error"})

    transport = httpx.MockTransport(handler)
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)
    with pytest.raises(httpx.HTTPStatusError):
        await client.unsave_post("u-1", "post-1")


@pytest.mark.asyncio
async def test_unsave_post_raises_on_401():
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"message": "unauthorized"})

    transport = httpx.MockTransport(handler)
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)
    with pytest.raises(MattermostTokenInvalidError):
        await client.unsave_post("u-1", "post-1")


@pytest.mark.asyncio
async def test_post_exists_returns_true_on_200():
    captured: dict = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        captured["path"] = request.url.path
        return httpx.Response(
            200,
            json={
                "id": "post-1",
                "channel_id": "c1",
                "user_id": "u1",
                "message": "hi",
                "create_at": 1,
            },
        )

    transport = httpx.MockTransport(handler)
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)
    exists = await client.post_exists("post-1")
    assert exists is True
    assert captured["path"] == "/posts/post-1"


@pytest.mark.asyncio
async def test_post_exists_returns_false_on_404():
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(404, json={"message": "not found"})

    transport = httpx.MockTransport(handler)
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)
    exists = await client.post_exists("post-gone")
    assert exists is False


@pytest.mark.asyncio
async def test_post_exists_raises_on_401():
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"message": "unauthorized"})

    transport = httpx.MockTransport(handler)
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)
    with pytest.raises(MattermostTokenInvalidError):
        await client.post_exists("post-1")


@pytest.mark.asyncio
async def test_post_exists_raises_on_500():
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, json={"message": "server error"})

    transport = httpx.MockTransport(handler)
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)
    with pytest.raises(httpx.HTTPStatusError):
        await client.post_exists("post-1")


@pytest.mark.asyncio
async def test_get_posts_bulk_exposes_update_at_ms():
    """MMPost must carry update_at so sync can detect edits to existing cards."""

    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "order": ["post-1"],
                "posts": {
                    "post-1": {
                        "id": "post-1",
                        "channel_id": "c1",
                        "user_id": "u1",
                        "message": "edited",
                        "create_at": 1_700_000_000_000,
                        "update_at": 1_700_000_999_000,
                        "root_id": "",
                    }
                },
            },
        )

    transport = httpx.MockTransport(handler)
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)
    posts = await client.get_posts_bulk(["post-1"])
    assert posts["post-1"].update_at_ms == 1_700_000_999_000


@pytest.mark.asyncio
async def test_autocomplete_users_searches_in_channel_and_parses():
    captured: dict = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        import json as _json

        captured["method"] = request.method
        captured["path"] = request.url.path
        captured["body"] = _json.loads(await request.aread())
        return httpx.Response(
            200,
            json=[
                {
                    "id": "u-1",
                    "username": "alice",
                    "first_name": "Alice",
                    "last_name": "Anderson",
                    "last_picture_update": 1_700_000_000_000,
                },
                {"id": "u-2", "username": "bob", "nickname": "Bobby"},
                {"id": "u-3", "username": "carol"},
            ],
        )

    transport = httpx.MockTransport(handler)
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)
    result = await client.autocomplete_users("chan-1", "a", limit=20)

    # Channel scoping is enforced server-side via POST /users/search with
    # in_channel_id (not /users/autocomplete, whose `users` bucket leaked
    # non-members on some MM servers).
    assert captured["method"] == "POST"
    assert captured["path"].endswith("/users/search")
    assert captured["body"] == {"term": "a", "in_channel_id": "chan-1", "limit": 20}
    assert [u.id for u in result] == ["u-1", "u-2", "u-3"]
    assert result[0] == MMUserAutocomplete(
        id="u-1",
        username="alice",
        display_name="Alice Anderson",
        last_picture_update=1_700_000_000_000,
    )
    # Falls back to nickname when no name parts.
    assert result[1].display_name == "Bobby"
    # Falls back to username when nothing else.
    assert result[2].display_name == "carol"
    assert result[2].last_picture_update == 0


@pytest.mark.asyncio
async def test_autocomplete_users_raises_token_invalid_on_401():
    transport = httpx.MockTransport(lambda _r: httpx.Response(401, content=b""))
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)
    with pytest.raises(MattermostTokenInvalidError):
        await client.autocomplete_users("chan-1", "a")


@pytest.mark.asyncio
async def test_autocomplete_users_wraps_other_errors_without_leaking_body():
    transport = httpx.MockTransport(
        lambda _r: httpx.Response(500, content=b"internal stack trace with secrets")
    )
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)
    with pytest.raises(MattermostError) as exc:
        await client.autocomplete_users("chan-1", "a")
    assert "secrets" not in str(exc.value)
    assert "HTTP 500" in str(exc.value)


@pytest.mark.asyncio
async def test_autocomplete_users_non_list_payload_returns_empty():
    transport = httpx.MockTransport(lambda _r: httpx.Response(200, json={"users": "nope"}))
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)
    assert await client.autocomplete_users("chan-1", "a") == []


@pytest.mark.asyncio
async def test_autocomplete_users_skips_non_dict_and_idless_entries():
    transport = httpx.MockTransport(
        lambda _r: httpx.Response(
            200,
            json=[
                "not-a-dict",
                {"username": "noid"},
                {"id": "", "username": "emptyid"},
                {"id": "u-ok", "username": "ok"},
            ],
        )
    )
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)
    result = await client.autocomplete_users("chan-1", "a")
    assert [u.id for u in result] == ["u-ok"]


@pytest.mark.asyncio
async def test_list_channel_members_parses_in_channel_array():
    captured: dict = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        return httpx.Response(
            200,
            json=[
                {
                    "id": "u-1",
                    "username": "alice",
                    "first_name": "Alice",
                    "last_name": "Anderson",
                    "last_picture_update": 1_700_000_000_000,
                },
                {"id": "u-2", "username": "bob", "nickname": "Bobby"},
                "not-a-dict",
            ],
        )

    transport = httpx.MockTransport(handler)
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)
    result = await client.list_channel_members("chan-1", limit=60)

    assert "in_channel=chan-1" in captured["url"]
    assert "per_page=60" in captured["url"]
    assert [u.id for u in result] == ["u-1", "u-2"]
    assert result[0].display_name == "Alice Anderson"
    assert result[1].display_name == "Bobby"


@pytest.mark.asyncio
async def test_list_channel_members_raises_token_invalid_on_401():
    transport = httpx.MockTransport(lambda _r: httpx.Response(401, content=b""))
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)
    with pytest.raises(MattermostTokenInvalidError):
        await client.list_channel_members("chan-1")


@pytest.mark.asyncio
async def test_list_channel_members_wraps_other_errors_without_leaking_body():
    transport = httpx.MockTransport(
        lambda _r: httpx.Response(500, content=b"server internals with secrets")
    )
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)
    with pytest.raises(MattermostError) as exc:
        await client.list_channel_members("chan-1")
    assert "secrets" not in str(exc.value)
    assert "HTTP 500" in str(exc.value)


@pytest.mark.asyncio
async def test_list_channel_members_non_list_payload_returns_empty():
    transport = httpx.MockTransport(lambda _r: httpx.Response(200, json={"not": "a list"}))
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)
    assert await client.list_channel_members("chan-1") == []


# ---------- get_client_config ----------------------------------------------


@pytest.mark.asyncio
async def test_get_client_config_parses_the_servers_own_limits():
    """MM hands its file limits to every logged-in client, as strings."""
    captured: dict = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        return httpx.Response(
            200,
            json={
                "MaxFileSize": "52428800",
                "EnableFileAttachments": "true",
                "Version": "9.5.0",
            },
        )

    client = MattermostClient(
        "https://mm.example/api/v4", "tok", transport=httpx.MockTransport(handler)
    )
    limits = await client.get_client_config()

    assert "/config/client" in captured["url"]
    assert "format=old" in captured["url"]
    assert limits.max_file_size == 52428800
    assert limits.file_attachments_enabled is True


@pytest.mark.asyncio
async def test_get_client_config_reports_attachments_disabled():
    """A server with attachments off is parsed as disabled. Enforcing it - hiding
    the paperclip - lands with the composer in phase 2b; here we only prove the value
    survives the round-trip so 2b has something true to read."""

    async def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200, json={"MaxFileSize": "104857600", "EnableFileAttachments": "false"}
        )

    client = MattermostClient(
        "https://mm.example/api/v4", "tok", transport=httpx.MockTransport(handler)
    )
    limits = await client.get_client_config()

    assert limits.file_attachments_enabled is False


@pytest.mark.asyncio
async def test_get_client_config_leaves_max_file_size_none_when_unusable():
    """A missing or non-numeric MaxFileSize means "the server did not tell us".

    None, not a guess: the caller then falls back to Mattermost's own default rather
    than to a number of ours that could be wrong in either direction.
    """

    async def handler(request: httpx.Request) -> httpx.Response:
        # Two ways a server can decline to tell us: a value we cannot parse, and no
        # value at all.
        if "second" in str(request.url):
            return httpx.Response(200, json={})
        return httpx.Response(200, json={"MaxFileSize": "not-a-number"})

    client = MattermostClient(
        "https://mm.example/api/v4", "tok", transport=httpx.MockTransport(handler)
    )
    limits = await client.get_client_config()

    assert limits.max_file_size is None
    # EnableFileAttachments absent -> MM's default of enabled.
    assert limits.file_attachments_enabled is True

    absent = MattermostClient(
        "https://mm.example/api/v4/second", "tok", transport=httpx.MockTransport(handler)
    )
    assert (await absent.get_client_config()).max_file_size is None


@pytest.mark.asyncio
async def test_get_client_config_raises_on_invalid_token():
    async def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"message": "unauthorized"})

    client = MattermostClient(
        "https://mm.example/api/v4", "tok", transport=httpx.MockTransport(handler)
    )
    with pytest.raises(MattermostTokenInvalidError):
        await client.get_client_config()


@pytest.mark.asyncio
async def test_get_client_config_raises_on_server_error():
    async def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, text="boom")

    client = MattermostClient(
        "https://mm.example/api/v4", "tok", transport=httpx.MockTransport(handler)
    )
    with pytest.raises(httpx.HTTPStatusError):
        await client.get_client_config()


@pytest.mark.asyncio
async def test_save_post_puts_the_flagged_preference():
    """Promoting saves the post first, so this is the write the whole
    save-before-insert ordering rests on: PUT /users/{id}/preferences with the
    flagged_post category, the same shape unsave_post deletes."""
    captured: dict = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        captured["method"] = request.method
        captured["path"] = request.url.path
        captured["body"] = json.loads(request.content)
        return httpx.Response(200, json={"status": "OK"})

    transport = httpx.MockTransport(handler)
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)

    await client.save_post("u-1", "post-1")

    assert captured["method"] == "PUT"
    assert captured["path"] == "/users/u-1/preferences"
    assert captured["body"] == [
        {"user_id": "u-1", "category": "flagged_post", "name": "post-1", "value": "true"}
    ]


@pytest.mark.asyncio
async def test_save_post_raises_on_401():
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"message": "unauthorized"})

    transport = httpx.MockTransport(handler)
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)
    with pytest.raises(MattermostTokenInvalidError):
        await client.save_post("u-1", "post-1")


@pytest.mark.asyncio
async def test_save_post_raises_on_500():
    """A failed save must not read as a saved post: the card insert that
    follows would then stand alone and be auto-completed by the next sync."""

    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, json={"message": "server error"})

    transport = httpx.MockTransport(handler)
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)
    with pytest.raises(httpx.HTTPStatusError):
        await client.save_post("u-1", "post-1")
