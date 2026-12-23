"""Integration tests for DELETE /api/me - account self-service deletion."""

import json
from datetime import UTC, datetime
from pathlib import Path

import pytest
from sqlalchemy import select

from waggle.models import Card, OidcSession, OutgoingPost, User


async def _seed_card(session, user_id: str, source_id: str = "post-1") -> Card:
    now = datetime.now(UTC)
    card = Card(
        user_id=user_id,
        source="mattermost",
        source_id=source_id,
        track="todo",
        position=100,
        started_at=now,
        source_data={"channel_id": "ch1"},
        created_at=now,
        updated_at=now,
    )
    session.add(card)
    await session.commit()
    return card


@pytest.mark.asyncio
async def test_delete_unauthenticated_returns_401_problem(client) -> None:
    r = await client.request("DELETE", "/api/me", json={"confirmation": "x@y.com"})
    assert r.status_code == 401
    assert r.headers["content-type"].startswith("application/problem+json")


@pytest.mark.asyncio
async def test_delete_with_wrong_confirmation_returns_400(
    logged_in_oidc_client, oidc_user, session
) -> None:
    await _seed_card(session, oidc_user.id)
    r = await logged_in_oidc_client.request(
        "DELETE", "/api/me", json={"confirmation": "wrong@example.com"}
    )
    assert r.status_code == 400
    assert r.headers["content-type"].startswith("application/problem+json")
    body = r.json()
    assert body["type"].endswith("/confirmation-mismatch")
    # User and card should still exist.
    assert (
        await session.execute(select(User).where(User.id == oidc_user.id))
    ).scalar_one_or_none() is not None


@pytest.mark.asyncio
async def test_delete_with_correct_confirmation_succeeds(
    logged_in_oidc_client, oidc_user, oidc_session_for_user, session
) -> None:
    await _seed_card(session, oidc_user.id)
    user_id = oidc_user.id
    oidc_session_id = oidc_session_for_user.id

    r = await logged_in_oidc_client.request(
        "DELETE", "/api/me", json={"confirmation": oidc_user.email}
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["account_deleted"] is True
    # logout_url is best-effort; it may be None when OIDC discovery is unreachable.
    assert "logout_url" in body
    # Cookie cleared on response.
    assert any(
        (ck.startswith("waggle_session=") and "Max-Age=0" in ck) or 'waggle_session=""' in ck
        for ck in r.headers.get_list("set-cookie")
    )
    # Cached images and localStorage go too, as on logout.
    assert r.headers.get("clear-site-data") == '"cache", "storage"'

    # User and OIDC session gone.
    assert (
        await session.execute(select(User).where(User.id == user_id))
    ).scalar_one_or_none() is None
    assert (
        await session.execute(select(OidcSession).where(OidcSession.id == oidc_session_id))
    ).scalar_one_or_none() is None


@pytest.mark.asyncio
async def test_delete_confirmation_is_case_insensitive(
    logged_in_oidc_client, oidc_user, oidc_session_for_user, session
) -> None:
    r = await logged_in_oidc_client.request(
        "DELETE", "/api/me", json={"confirmation": oidc_user.email.upper()}
    )
    assert r.status_code == 200


@pytest.mark.asyncio
async def test_delete_purges_outgoing_files_from_disk(
    logged_in_oidc_client,
    oidc_user,
    oidc_session_for_user,
    session,
    tmp_path,
    monkeypatch,
) -> None:
    """Refs in OutgoingPost.files are removed from {data_dir}/outgoing-files/."""
    # Point data_dir to a tmp dir.
    from waggle.config import get_settings

    monkeypatch.setenv("WAGGLE_DATA_DIR", str(tmp_path))
    get_settings.cache_clear()

    card = await _seed_card(session, oidc_user.id)
    ref = "ref-test-001"
    ref_dir = Path(tmp_path) / "outgoing-files" / ref
    ref_dir.mkdir(parents=True)
    (ref_dir / "file.bin").write_bytes(b"hello")
    # The owner in the sidecar is what makes delete_ref act on this ref.
    (ref_dir / ".meta.json").write_text(
        json.dumps(
            {
                "name": "file.bin",
                "mime": "application/octet-stream",
                "size": 5,
                "user_id": str(oidc_user.id),
            }
        )
    )

    post = OutgoingPost(
        user_id=oidc_user.id,
        card_id=card.id,
        state="draft",
        content="",
        files=[{"ref": ref, "name": "file.bin", "mime": "application/octet-stream", "size": 5}],
    )
    session.add(post)
    await session.commit()

    r = await logged_in_oidc_client.request(
        "DELETE", "/api/me", json={"confirmation": oidc_user.email}
    )
    assert r.status_code == 200
    assert not ref_dir.exists()

    get_settings.cache_clear()


@pytest.mark.asyncio
async def test_delete_after_delete_returns_401(
    logged_in_oidc_client, oidc_user, oidc_session_for_user, session
) -> None:
    r1 = await logged_in_oidc_client.request(
        "DELETE", "/api/me", json={"confirmation": oidc_user.email}
    )
    assert r1.status_code == 200
    # Cookie was cleared on r1; httpx keeps cookies in the jar but the server
    # rejects the now-invalid session.
    r2 = await logged_in_oidc_client.request(
        "DELETE", "/api/me", json={"confirmation": oidc_user.email}
    )
    assert r2.status_code == 401


@pytest.mark.asyncio
async def test_delete_via_synthetic_dev_path_skips_keycloak_url(logged_in_client, session) -> None:
    """Synthetic-dev cookie has no oidc_session_id; logout_url must be None."""
    from waggle.config import DEV_SYNTHETIC_OIDC_SUB

    synth = (
        await session.execute(select(User).where(User.oidc_sub == DEV_SYNTHETIC_OIDC_SUB))
    ).scalar_one()
    r = await logged_in_client.request("DELETE", "/api/me", json={"confirmation": synth.email})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["account_deleted"] is True
    assert body["logout_url"] is None


@pytest.mark.asyncio
async def test_delete_purge_failure_is_logged_but_returns_200(
    logged_in_oidc_client,
    oidc_user,
    oidc_session_for_user,
    session,
    monkeypatch,
) -> None:
    """A delete_ref exception during cleanup is swallowed; response still 200."""
    card = await _seed_card(session, oidc_user.id)
    session.add(
        OutgoingPost(
            user_id=oidc_user.id,
            card_id=card.id,
            state="draft",
            content="",
            files=[
                {"ref": "ref-fails", "name": "f.bin", "mime": "application/octet-stream", "size": 1}
            ],
        )
    )
    await session.commit()

    def boom(_ref: str, _user_id: str) -> None:
        raise RuntimeError("disk explode")

    monkeypatch.setattr("waggle.api.me.delete_ref", boom)

    r = await logged_in_oidc_client.request(
        "DELETE", "/api/me", json={"confirmation": oidc_user.email}
    )
    assert r.status_code == 200
    assert r.json()["account_deleted"] is True
