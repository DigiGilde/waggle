import httpx
import pytest

from waggle.integrations.mattermost import (
    MattermostClient,
    MattermostError,
    MattermostTokenInvalidError,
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
async def test_create_post_rejects_more_than_5_file_ids():
    transport = httpx.MockTransport(lambda r: httpx.Response(500))
    client = MattermostClient("https://mm.example.org", "tok", transport=transport)
    with pytest.raises(ValueError, match="max 5"):
        await client.create_post(
            channel_id="c",
            message="x",
            file_ids=["a", "b", "c", "d", "e", "f"],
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
