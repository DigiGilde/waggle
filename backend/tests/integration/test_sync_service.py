"""Integration tests for sync_service base_url re-validation."""

import os

import httpx
from sqlalchemy import select

from waggle.crypto import encrypt_token
from waggle.integrations import mattermost as mm_module
from waggle.models import Card, ConnectedAccount
from waggle.services import sync_service


async def _seed_account(session, user_id: str, base_url: str) -> ConnectedAccount:
    secret = os.environ["WAGGLE_SECRET_KEY"]
    account = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url=base_url,
        token_encrypted=encrypt_token("placeholder-token-12345", secret),
        status="ok",
        status_detail=None,
        meta={"user_id": "u1", "base_url": base_url},
    )
    session.add(account)
    await session.flush()
    return account


async def test_sync_mattermost_skips_invalid_base_url(session, user_id, caplog) -> None:
    account = await _seed_account(session, user_id, "http://169.254.169.254")
    secret = os.environ["WAGGLE_SECRET_KEY"]

    result = await sync_service.sync_mattermost(session, account, secret)

    assert "base_url invalid" in result.errors
    assert result.imported == 0

    # Account row is intact.
    q = select(ConnectedAccount).where(ConnectedAccount.id == account.id)
    refreshed = (await session.execute(q)).scalar_one()
    assert refreshed.status == "ok"
    assert refreshed.meta["base_url"] == "http://169.254.169.254"


async def test_retry_cleanup_skips_invalid_base_url(session, user_id) -> None:
    account = await _seed_account(session, user_id, "https://127.0.0.1")
    secret = os.environ["WAGGLE_SECRET_KEY"]

    result = await sync_service.retry_cleanup(session, account, secret)

    assert result.cleanup_succeeded == 0
    assert result.cleanup_failed == 0


# Below: B3/B4/B6 integration coverage. These patch MattermostClient methods
# directly on the class (same pattern as test_mm_thread_api) so the sync
# service can exercise the full flow without real HTTP.


def _install_mm_stubs(
    monkeypatch,
    *,
    flagged_ids: list[str] | None = None,
    posts: dict[str, mm_module.MMPost] | None = None,
    post_exists_map: dict[str, bool] | None = None,
    unsave_status: int = 200,
):
    """Install minimal MattermostClient stubs for sync_service flows.

    unsave_status simulates the HTTP response of POST .../preferences/delete.
    200 = success, 404 = already unsaved (should be treated as success),
    500 = real error (surfaces as cleanup_failed).
    """

    async def fake_list_flagged(self, user_id):  # type: ignore[no-untyped-def]
        return list(flagged_ids or [])

    async def fake_get_posts_bulk(self, post_ids):  # type: ignore[no-untyped-def]
        return {pid: posts[pid] for pid in post_ids if pid in (posts or {})}

    async def fake_post_exists(self, post_id):  # type: ignore[no-untyped-def]
        if post_exists_map is None:
            return True
        return post_exists_map.get(post_id, True)

    async def fake_unsave(self, user_id, post_id):  # type: ignore[no-untyped-def]
        # Simulate httpx status handling exactly like the real implementation.
        if unsave_status == 200 or unsave_status == 404:
            return
        # Non-OK, non-404: raise like httpx.raise_for_status would.
        req = httpx.Request("POST", "https://stub/preferences/delete")
        resp = httpx.Response(unsave_status, request=req)
        raise httpx.HTTPStatusError("stub error", request=req, response=resp)

    async def fake_get_channel(self, channel_id, ttl=3600.0):  # type: ignore[no-untyped-def]
        return mm_module.MMChannel(
            id=channel_id,
            name="dev",
            display_name="Dev",
            team_id="t1",
            type="O",
        )

    async def fake_get_team_name(self, team_id, ttl=3600.0):  # type: ignore[no-untyped-def]
        return "team"

    async def fake_first_team(self, ttl=3600.0):  # type: ignore[no-untyped-def]
        return "team"

    monkeypatch.setattr(mm_module.MattermostClient, "list_flagged_post_ids", fake_list_flagged)
    monkeypatch.setattr(mm_module.MattermostClient, "get_posts_bulk", fake_get_posts_bulk)
    monkeypatch.setattr(mm_module.MattermostClient, "post_exists", fake_post_exists)
    monkeypatch.setattr(mm_module.MattermostClient, "unsave_post", fake_unsave)
    monkeypatch.setattr(mm_module.MattermostClient, "get_channel", fake_get_channel)
    monkeypatch.setattr(mm_module.MattermostClient, "get_team_name", fake_get_team_name)
    monkeypatch.setattr(mm_module.MattermostClient, "get_my_first_team_name", fake_first_team)


def _mk_mm_post(
    post_id: str,
    *,
    message: str = "hoi",
    create_at: int = 1_700_000_000_000,
    update_at: int = 0,
) -> mm_module.MMPost:
    return mm_module.MMPost(
        id=post_id,
        channel_id="c1",
        user_id="u-author",
        message=message,
        create_at_ms=create_at,
        root_id=None,
        files=[],
        reply_count=0,
        update_at_ms=update_at,
    )


async def test_retry_cleanup_succeeds_on_404_from_mm(session, user_id, monkeypatch) -> None:
    """B3: MM returning 404 on preferences/delete = target state (already unsaved).
    retry_cleanup should mark such a card as succeeded, not failed."""
    account = await _seed_account(session, user_id, "https://mm.example/api/v4")
    secret = os.environ["WAGGLE_SECRET_KEY"]

    from datetime import UTC, datetime

    card = Card(
        user_id=account.user_id,
        account_id=account.id,
        source="mattermost",
        source_id="p-404",
        track="inbox",
        completed_at=datetime.now(UTC),
        position=100,
        cleanup_status="failed",
        cleanup_attempts=3,
        cleanup_last_error="boom",
        source_data={"post_id": "p-404", "message": "x"},
    )
    session.add(card)
    await session.flush()

    _install_mm_stubs(monkeypatch, unsave_status=404)

    result = await sync_service.retry_cleanup(session, account, secret)

    assert result.cleanup_succeeded == 1
    assert result.cleanup_failed == 0
    await session.refresh(card)
    assert card.cleanup_status == "succeeded"
    assert card.cleanup_last_error is None


async def test_sync_marks_deleted_post_as_externally_deleted(session, user_id, monkeypatch) -> None:
    """B4: when a flagged preference vanishes and MM says the post doesn't exist,
    record auto_done_reason='externally_deleted' so the UI can differentiate."""
    account = await _seed_account(session, user_id, "https://mm.example/api/v4")
    secret = os.environ["WAGGLE_SECRET_KEY"]

    from datetime import UTC, datetime

    card = Card(
        user_id=account.user_id,
        account_id=account.id,
        source="mattermost",
        source_id="p-gone",
        track="inbox",
        started_at=datetime.now(UTC),
        position=100,
        source_data={"post_id": "p-gone", "message": "old"},
    )
    session.add(card)
    await session.flush()

    _install_mm_stubs(
        monkeypatch,
        flagged_ids=[],  # no longer saved
        post_exists_map={"p-gone": False},  # and post is deleted
    )

    result = await sync_service.sync_mattermost(session, account, secret)

    assert result.auto_completed == 1
    await session.refresh(card)
    assert card.completed_at is not None
    assert card.source_data["auto_done_reason"] == "externally_deleted"


async def test_sync_marks_unsaved_post_as_externally_unsaved(session, user_id, monkeypatch) -> None:
    """B4 counterpart: preference removed but post still exists -> externally_unsaved."""
    account = await _seed_account(session, user_id, "https://mm.example/api/v4")
    secret = os.environ["WAGGLE_SECRET_KEY"]

    from datetime import UTC, datetime

    card = Card(
        user_id=account.user_id,
        account_id=account.id,
        source="mattermost",
        source_id="p-still-there",
        track="inbox",
        started_at=datetime.now(UTC),
        position=100,
        source_data={"post_id": "p-still-there", "message": "old"},
    )
    session.add(card)
    await session.flush()

    _install_mm_stubs(
        monkeypatch,
        flagged_ids=[],
        post_exists_map={"p-still-there": True},
    )

    result = await sync_service.sync_mattermost(session, account, secret)

    assert result.auto_completed == 1
    await session.refresh(card)
    assert card.completed_at is not None
    assert card.source_data["auto_done_reason"] == "externally_unsaved"


async def test_a_new_card_stores_only_the_refs(session, user_id, monkeypatch) -> None:
    """The import writes routing ids and nothing else: message, author and
    attachments are served live from Mattermost, never stored."""
    account = await _seed_account(session, user_id, "https://mm.example/api/v4")
    secret = os.environ["WAGGLE_SECRET_KEY"]

    post = _mk_mm_post("p-new", message="hoi allemaal")
    _install_mm_stubs(monkeypatch, flagged_ids=["p-new"], posts={"p-new": post})

    result = await sync_service.sync_mattermost(session, account, secret)

    assert result.imported == 1
    card = (await session.execute(select(Card).where(Card.source_id == "p-new"))).scalar_one()
    assert card.source_data == {
        "post_id": "p-new",
        "channel_id": "c1",
        "channel_name": "dev",
        "permalink": "https://mm.example/team/pl/p-new",
        "thread_root_id": None,
    }


async def test_an_edited_post_does_not_rewrite_source_data(session, user_id, monkeypatch) -> None:
    """Nothing an edit can change is stored any more, so an existing card is
    never re-fetched: the bulk call carries the new post ids only."""
    account = await _seed_account(session, user_id, "https://mm.example/api/v4")
    secret = os.environ["WAGGLE_SECRET_KEY"]

    from datetime import UTC
    from datetime import datetime as _dt

    refs = {
        "post_id": "p-edited",
        "channel_id": "c1",
        "channel_name": "dev",
        "permalink": "https://mm.example/team/pl/p-edited",
        "thread_root_id": None,
    }
    card = Card(
        user_id=account.user_id,
        account_id=account.id,
        source="mattermost",
        source_id="p-edited",
        track="inbox",
        started_at=_dt.now(UTC),
        position=100,
        source_data=dict(refs),
    )
    session.add(card)
    await session.flush()

    edited_post = _mk_mm_post("p-edited", message="edited text", update_at=1_700_000_900_000)
    _install_mm_stubs(
        monkeypatch,
        flagged_ids=["p-edited"],
        posts={"p-edited": edited_post},
    )
    fetched: list[list[str]] = []

    async def recording_bulk(self, post_ids):  # type: ignore[no-untyped-def]
        fetched.append(list(post_ids))
        return {"p-edited": edited_post}

    monkeypatch.setattr(mm_module.MattermostClient, "get_posts_bulk", recording_bulk)

    await sync_service.sync_mattermost(session, account, secret)

    await session.refresh(card)
    assert card.source_data == refs
    assert fetched == [], "an existing card must not be fetched again"
