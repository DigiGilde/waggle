"""Every API route bounds its request body; uploads and imports have more room."""

from collections.abc import AsyncIterator

import pytest
from httpx import ASGITransport, AsyncClient

from waggle.api.me import MAX_IMPORT_BYTES
from waggle.config import get_settings
from waggle.units import DEFAULT_MAX_REQUEST_BYTES

MB = 1024 * 1024


async def _chunks(size: int) -> AsyncIterator[bytes]:
    for _ in range(size // MB + 1):
        yield b"x" * MB


@pytest.mark.asyncio
async def test_an_ordinary_route_refuses_a_large_body(logged_in_client: AsyncClient) -> None:
    r = await logged_in_client.post(
        "/api/mm/people",
        content=b"x" * (DEFAULT_MAX_REQUEST_BYTES + 1),
        headers={"content-type": "application/json"},
    )
    assert r.status_code == 413
    # Inside the middleware, so the refusal is dressed like any other answer.
    assert r.headers["x-content-type-options"] == "nosniff"


@pytest.mark.asyncio
async def test_a_body_without_a_length_is_counted(logged_in_client: AsyncClient) -> None:
    r = await logged_in_client.post(
        "/api/mm/people",
        content=_chunks(DEFAULT_MAX_REQUEST_BYTES),
        headers={"content-type": "application/json"},
    )
    assert r.status_code == 413


@pytest.mark.asyncio
async def test_the_longest_message_fits(logged_in_client: AsyncClient) -> None:
    """200,000 emoji, each escaped to twelve bytes."""
    body = '{"content": "' + "\\ud83d\\ude00" * 200_000 + '"}'
    r = await logged_in_client.put(
        "/api/cards/00000000-0000-0000-0000-000000000000/draft",
        content=body.encode(),
        headers={"content-type": "application/json"},
    )
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_an_import_above_the_default_reaches_its_handler(
    logged_in_client: AsyncClient,
) -> None:
    r = await logged_in_client.post("/api/me/import", content=b"x" * MAX_IMPORT_BYTES)
    assert r.status_code == 400


@pytest.mark.asyncio
async def test_an_import_without_a_length_is_counted(logged_in_client: AsyncClient) -> None:
    r = await logged_in_client.post("/api/me/import", content=_chunks(MAX_IMPORT_BYTES + 2 * MB))
    assert r.status_code == 413


@pytest.mark.asyncio
async def test_an_upload_above_the_default_is_stored(
    logged_in_client: AsyncClient, tmp_path, monkeypatch
) -> None:
    monkeypatch.setenv("WAGGLE_DATA_DIR", str(tmp_path))
    get_settings.cache_clear()
    size = DEFAULT_MAX_REQUEST_BYTES + MB
    r = await logged_in_client.post(
        "/api/outgoing-files", files={"file": ("x.bin", b"x" * size, "application/octet-stream")}
    )
    assert r.status_code == 201
    assert r.json()["size"] == size


@pytest.mark.asyncio
async def test_the_upload_limit_follows_the_setting(
    logged_in_client: AsyncClient, monkeypatch
) -> None:
    monkeypatch.setenv("WAGGLE_ABSOLUTE_MAX_UPLOAD_BYTES", str(MB))
    get_settings.cache_clear()
    from waggle.main import create_app

    app = create_app(enable_lifespan=False)
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://testserver",
        cookies=logged_in_client.cookies,
    ) as c:
        r = await c.post("/api/outgoing-files", files={"file": ("x.bin", b"x" * 3 * MB)})
    assert r.status_code == 413
