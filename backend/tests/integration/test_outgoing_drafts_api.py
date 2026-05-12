"""Integration tests for /api/cards/{id}/draft and /api/cards/{id}/outgoing-files."""

import pytest
from httpx import AsyncClient

from waggle.config import get_settings
from waggle.models import Card


@pytest.fixture(autouse=True)
def isolated_data_dir(tmp_path, monkeypatch):
    """Each test gets its own outgoing-files dir under tmp_path.

    Also clamps WAGGLE_ALLOWED_ORIGINS to the test client's Origin so the
    middleware doesn't 403 us based on whatever .env shipped with the
    developer's checkout.
    """
    monkeypatch.setenv("WAGGLE_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("WAGGLE_ALLOWED_ORIGINS", "http://localhost:5173")
    get_settings.cache_clear()
    return tmp_path


async def _seed_card(session, user_id: str) -> Card:
    c = Card(
        user_id=user_id,
        source="mattermost",
        source_id="p-draft",
        track="inbox",
        position=100,
        source_data={"channel_id": "chan-1"},
    )
    session.add(c)
    await session.commit()
    await session.refresh(c)
    return c


@pytest.mark.asyncio
async def test_draft_requires_auth(client: AsyncClient, session, user_id):
    card = await _seed_card(session, user_id)
    r = await client.put(f"/api/cards/{card.id}/draft", json={"content": "hi"})
    assert r.status_code == 401, f"got {r.status_code}: {r.text}"


@pytest.mark.asyncio
async def test_draft_get_returns_200_null_when_absent(
    logged_in_client: AsyncClient, session, user_id
):
    """Card exists, user owns it, but no draft yet: 200 + null (not 404).

    404 is reserved for "card not found" (which also covers cross-user
    access via _ensure_card). "No draft yet" is a legitimate state.
    """
    card = await _seed_card(session, user_id)
    r = await logged_in_client.get(f"/api/cards/{card.id}/draft")
    assert r.status_code == 200
    assert r.json() is None


@pytest.mark.asyncio
async def test_draft_put_creates_then_get_returns_it(
    logged_in_client: AsyncClient, session, user_id
):
    card = await _seed_card(session, user_id)
    r = await logged_in_client.put(
        f"/api/cards/{card.id}/draft", json={"content": "hello", "file_refs": []}
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["card_id"] == card.id
    assert body["content"] == "hello"
    assert body["files"] == []

    r = await logged_in_client.get(f"/api/cards/{card.id}/draft")
    assert r.status_code == 200
    assert r.json()["content"] == "hello"


@pytest.mark.asyncio
async def test_draft_put_is_upsert(logged_in_client: AsyncClient, session, user_id):
    card = await _seed_card(session, user_id)
    await logged_in_client.put(f"/api/cards/{card.id}/draft", json={"content": "v1"})
    r = await logged_in_client.put(f"/api/cards/{card.id}/draft", json={"content": "v2"})
    assert r.status_code == 200
    assert r.json()["content"] == "v2"

    r = await logged_in_client.get(f"/api/cards/{card.id}/draft")
    assert r.json()["content"] == "v2"


@pytest.mark.asyncio
async def test_draft_delete_removes_it(logged_in_client: AsyncClient, session, user_id):
    card = await _seed_card(session, user_id)
    await logged_in_client.put(f"/api/cards/{card.id}/draft", json={"content": "hi"})
    r = await logged_in_client.delete(f"/api/cards/{card.id}/draft")
    assert r.status_code == 204

    # After delete: draft is gone, but the card is fine - so 200 + null,
    # matching test_draft_get_returns_200_null_when_absent.
    r = await logged_in_client.get(f"/api/cards/{card.id}/draft")
    assert r.status_code == 200
    assert r.json() is None


@pytest.mark.asyncio
async def test_draft_404_for_missing_card(logged_in_client: AsyncClient):
    r = await logged_in_client.put("/api/cards/no-such-card/draft", json={"content": "hi"})
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_outgoing_file_upload_returns_ref(logged_in_client: AsyncClient, session, user_id):
    card = await _seed_card(session, user_id)
    r = await logged_in_client.post(
        f"/api/cards/{card.id}/outgoing-files",
        files={"file": ("hello.txt", b"hello world", "text/plain")},
    )
    assert r.status_code == 201, r.text
    body = r.json()
    assert "ref" in body
    assert body["name"] == "hello.txt"
    assert body["mime"] == "text/plain"
    assert body["size"] == 11


@pytest.mark.asyncio
async def test_outgoing_file_attached_to_draft(
    logged_in_client: AsyncClient, session, user_id, isolated_data_dir
):
    card = await _seed_card(session, user_id)
    r = await logged_in_client.post(
        f"/api/cards/{card.id}/outgoing-files",
        files={"file": ("a.txt", b"abc", "text/plain")},
    )
    assert r.status_code == 201
    ref = r.json()["ref"]

    r = await logged_in_client.put(
        f"/api/cards/{card.id}/draft",
        json={"content": "draft with file", "file_refs": [ref]},
    )
    assert r.status_code == 200, r.text
    assert len(r.json()["files"]) == 1
    assert r.json()["files"][0]["ref"] == ref


@pytest.mark.asyncio
async def test_outgoing_file_delete_removes_local_dir(
    logged_in_client: AsyncClient, session, user_id, isolated_data_dir
):
    card = await _seed_card(session, user_id)
    r = await logged_in_client.post(
        f"/api/cards/{card.id}/outgoing-files",
        files={"file": ("a.txt", b"a", "text/plain")},
    )
    ref = r.json()["ref"]
    ref_dir = isolated_data_dir / "outgoing-files" / ref
    assert ref_dir.is_dir()

    r = await logged_in_client.delete(f"/api/outgoing-files/{ref}")
    assert r.status_code == 204
    assert not ref_dir.exists()


@pytest.mark.asyncio
async def test_outgoing_file_delete_idempotent(logged_in_client: AsyncClient):
    r = await logged_in_client.delete("/api/outgoing-files/nonexistent")
    assert r.status_code == 204


@pytest.mark.asyncio
async def test_draft_with_unknown_file_ref_returns_400(
    logged_in_client: AsyncClient, session, user_id
):
    card = await _seed_card(session, user_id)
    r = await logged_in_client.put(
        f"/api/cards/{card.id}/draft",
        json={"content": "x", "file_refs": ["bogusref123"]},
    )
    assert r.status_code == 400


@pytest.mark.asyncio
async def test_outgoing_file_path_traversal_blocked(logged_in_client: AsyncClient):
    """A ref with .. or / must be rejected at the API boundary."""
    r = await logged_in_client.delete("/api/outgoing-files/..")
    # 404 is also acceptable (FastAPI may route this to a different handler);
    # the key invariant is that no traversal happens. Both 400 and 404 mean
    # we did not act on the bad ref.
    assert r.status_code in {400, 404}
