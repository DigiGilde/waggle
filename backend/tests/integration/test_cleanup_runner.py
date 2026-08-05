"""Integration tests for the cleanup tick-loop (issue #25)."""

from __future__ import annotations

import os
from datetime import UTC, datetime, timedelta

import httpx
import pytest_asyncio
from sqlalchemy import text

from tests.conftest import test_schema_name as schema_name
from waggle.crypto import encrypt_token
from waggle.db import get_session_factory, reset_engine_for_tests
from waggle.integrations import mattermost as mm_module
from waggle.models import Base, Card, ConnectedAccount
from waggle.services import cleanup_runner


@pytest_asyncio.fixture
async def shared_session():
    """Override session that uses a real engine so cleanup_runner's own
    session_scope() opens against the same DB the test sees.

    cleanup_runner intentionally creates its own sessions (one per phase),
    so we cannot just use the per-test `session` fixture - it would not
    share the DB with cleanup_runner's session_scope() calls. Instead,
    initialize the engine here and yield a session backed by the same
    factory cleanup_runner will pull from.
    """
    from waggle.config import get_settings

    get_settings.cache_clear()
    reset_engine_for_tests()

    from waggle.db import get_engine

    schema = schema_name()
    engine = get_engine()
    async with engine.begin() as conn:
        await conn.execute(text(f'CREATE SCHEMA IF NOT EXISTS "{schema}"'))
        await conn.run_sync(Base.metadata.create_all)

    factory = get_session_factory()
    async with factory() as s:
        yield s

    async with engine.begin() as conn:
        await conn.execute(text(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE'))
    await engine.dispose()
    reset_engine_for_tests()


@pytest_asyncio.fixture
async def user_id(shared_session) -> str:
    """Local user_id fixture scoped to shared_session (not the top-level session)."""
    from sqlalchemy import select

    from waggle.config import DEV_SYNTHETIC_EMAIL, DEV_SYNTHETIC_OIDC_SUB
    from waggle.models import User
    from waggle.models.base import utcnow

    existing = (
        await shared_session.execute(select(User).where(User.oidc_sub == DEV_SYNTHETIC_OIDC_SUB))
    ).scalar_one_or_none()
    if existing is not None:
        return existing.id
    user = User(
        oidc_sub=DEV_SYNTHETIC_OIDC_SUB,
        email=DEV_SYNTHETIC_EMAIL,
        terms_accepted_at=utcnow(),
        terms_version=1,
    )
    shared_session.add(user)
    await shared_session.flush()
    return user.id


async def _seed_account(session, user_id: str) -> ConnectedAccount:
    secret = os.environ["WAGGLE_SECRET_KEY"]
    account = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url="https://mm.example/api/v4",
        token_encrypted=encrypt_token("placeholder-token-12345", secret),
        status="ok",
        status_detail=None,
        meta={"user_id": "u1", "base_url": "https://mm.example/api/v4"},
    )
    session.add(account)
    await session.flush()
    return account


async def _seed_pending_card(
    session,
    user_id: str,
    *,
    source_id: str = "p1",
    scheduled_at: datetime | None = None,
    cleanup_status: str = "pending",
    account_id: str | None = None,
) -> Card:
    from datetime import UTC
    from datetime import datetime as _dt

    card = Card(
        user_id=user_id,
        account_id=account_id,
        source="mattermost",
        source_id=source_id,
        track="inbox",
        completed_at=_dt.now(UTC),
        position=100,
        cleanup_status=cleanup_status,
        cleanup_scheduled_at=scheduled_at,
        source_data={"post_id": source_id, "message": "x"},
    )
    session.add(card)
    await session.flush()
    return card


def _install_unsave_stub(monkeypatch, *, status: int = 200, log: list | None = None):
    """Stub MattermostClient.unsave_post with a configurable HTTP status.

    log: optional list - each call appends the post_id, so tests can assert
    "tick-loop only fired N times" behaviour.
    """

    async def fake_unsave(self, user_id, post_id):  # type: ignore[no-untyped-def]
        if log is not None:
            log.append(post_id)
        if status in (200, 404):
            return
        if status == 401:
            raise mm_module.MattermostTokenInvalidError("unauthorized")
        req = httpx.Request("POST", "https://stub/preferences/delete")
        resp = httpx.Response(status, request=req)
        raise httpx.HTTPStatusError("stub error", request=req, response=resp)

    monkeypatch.setattr(mm_module.MattermostClient, "unsave_post", fake_unsave)


async def test_tick_picks_up_due_cards_and_marks_succeeded(
    shared_session, user_id, monkeypatch
) -> None:
    """Card with scheduled_at in the past gets picked up + unsaved."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_pending_card(
        shared_session,
        user_id,
        scheduled_at=datetime.now(UTC) - timedelta(seconds=1),
        account_id=account.id,
    )
    await shared_session.commit()

    _install_unsave_stub(monkeypatch, status=200)

    await cleanup_runner.run_one_tick()

    await shared_session.refresh(card)
    assert card.cleanup_status == "succeeded"
    assert card.cleanup_scheduled_at is None
    assert card.cleanup_last_error is None


async def test_tick_skips_cards_scheduled_in_the_future(
    shared_session, user_id, monkeypatch
) -> None:
    """Window not yet expired = leave alone (cleanup_status stays pending)."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_pending_card(
        shared_session,
        user_id,
        scheduled_at=datetime.now(UTC) + timedelta(seconds=30),
        account_id=account.id,
    )
    await shared_session.commit()

    log: list = []
    _install_unsave_stub(monkeypatch, status=200, log=log)

    await cleanup_runner.run_one_tick()

    await shared_session.refresh(card)
    assert card.cleanup_status == "pending"
    assert log == [], "MM API should not have been called"


def _to_aware(dt: datetime) -> datetime:
    """Re-attach UTC so a naive value still compares."""
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=UTC)


async def test_tick_handles_token_invalid(shared_session, user_id, monkeypatch) -> None:
    """401 from MM: account marked expired, card pushed back to pending+5min."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_pending_card(
        shared_session,
        user_id,
        scheduled_at=datetime.now(UTC) - timedelta(seconds=1),
        account_id=account.id,
    )
    await shared_session.commit()

    _install_unsave_stub(monkeypatch, status=401)

    await cleanup_runner.run_one_tick()

    await shared_session.refresh(card)
    await shared_session.refresh(account)
    assert card.cleanup_status == "pending"
    assert card.cleanup_scheduled_at is not None
    # Pushed ~5 minutes into the future.
    delta = (_to_aware(card.cleanup_scheduled_at) - datetime.now(UTC)).total_seconds()
    assert 4 * 60 <= delta <= 6 * 60
    assert account.status == "expired"


async def test_tick_5xx_uses_exponential_backoff(shared_session, user_id, monkeypatch) -> None:
    """500 from MM: increment attempts, reschedule with backoff."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_pending_card(
        shared_session,
        user_id,
        scheduled_at=datetime.now(UTC) - timedelta(seconds=1),
        account_id=account.id,
    )
    await shared_session.commit()

    _install_unsave_stub(monkeypatch, status=500)

    await cleanup_runner.run_one_tick()

    await shared_session.refresh(card)
    assert card.cleanup_status == "pending"
    assert card.cleanup_attempts == 1
    assert card.cleanup_last_error is not None
    assert card.cleanup_scheduled_at is not None
    # Backoff is min(2^1, 240) = 2 minutes.
    delta = (_to_aware(card.cleanup_scheduled_at) - datetime.now(UTC)).total_seconds()
    assert 60 <= delta <= 3 * 60


async def test_tick_gives_up_after_8_attempts(shared_session, user_id, monkeypatch) -> None:
    """8th failure -> cleanup_status='failed', stop scheduling."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_pending_card(
        shared_session,
        user_id,
        scheduled_at=datetime.now(UTC) - timedelta(seconds=1),
        account_id=account.id,
    )
    card.cleanup_attempts = 7  # next failure tips it over.
    await shared_session.commit()

    _install_unsave_stub(monkeypatch, status=500)

    await cleanup_runner.run_one_tick()

    await shared_session.refresh(card)
    assert card.cleanup_status == "failed"
    assert card.cleanup_scheduled_at is None
    assert card.cleanup_attempts == 8


async def test_tick_marks_running_before_calling_mm(shared_session, user_id, monkeypatch) -> None:
    """Race-guard: between phase 1 (mark running) and phase 2 (MM call),
    the cancel endpoint must see cleanup_status='running' and fail.
    Capture this by making unsave_post observe the card mid-flight."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_pending_card(
        shared_session,
        user_id,
        scheduled_at=datetime.now(UTC) - timedelta(seconds=1),
        account_id=account.id,
    )
    await shared_session.commit()
    card_id = card.id

    observed: list[str] = []

    async def observing_unsave(self, user_id, post_id):  # type: ignore[no-untyped-def]
        # Read cleanup_status from a fresh session - phase 1 must have
        # committed the running flag by now.
        from waggle.db import session_scope

        async with session_scope() as s:
            row = await s.get(Card, card_id)
            observed.append(row.cleanup_status if row else "missing")

    monkeypatch.setattr(mm_module.MattermostClient, "unsave_post", observing_unsave)

    await cleanup_runner.run_one_tick()

    assert observed == [
        "running"
    ], "card should be marked running before MM call so cancel can race-guard"


async def test_tick_handles_404_as_success(shared_session, user_id, monkeypatch) -> None:
    """B3 from existing test_sync_service: 404 = already unsaved = success."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_pending_card(
        shared_session,
        user_id,
        scheduled_at=datetime.now(UTC) - timedelta(seconds=1),
        account_id=account.id,
    )
    await shared_session.commit()

    _install_unsave_stub(monkeypatch, status=404)

    await cleanup_runner.run_one_tick()

    await shared_session.refresh(card)
    assert card.cleanup_status == "succeeded"


async def test_tick_no_account_marks_failed(shared_session, user_id, monkeypatch) -> None:
    """No MM account at all: roll the in-flight cards back to failed.
    Edge case for testing - in production the user always has an account
    when a card was marked pending."""
    card = await _seed_pending_card(
        shared_session, user_id, scheduled_at=datetime.now(UTC) - timedelta(seconds=1)
    )
    await shared_session.commit()

    await cleanup_runner.run_one_tick()

    await shared_session.refresh(card)
    assert card.cleanup_status == "failed"
    assert card.cleanup_last_error == "no MM account"


async def test_tick_idempotent_on_empty_db(shared_session, monkeypatch) -> None:
    """No due cards = noop. cleanup_runner must not crash on an empty DB."""
    log: list = []
    _install_unsave_stub(monkeypatch, status=200, log=log)

    await cleanup_runner.run_one_tick()

    assert log == []


async def test_tick_token_invalid_account_unlinked_midtick(
    shared_session, user_id, monkeypatch
) -> None:
    """Account (and its cascaded card) vanish mid-unsave: the token-invalid
    handler must not crash - the `if acc_id` falsy branch."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_pending_card(
        shared_session,
        user_id,
        scheduled_at=datetime.now(UTC) - timedelta(seconds=1),
        account_id=account.id,
    )
    card_id = card.id
    account_id = account.id
    await shared_session.commit()

    async def fake_unsave(self, mm_user_id, post_id):  # type: ignore[no-untyped-def]
        from waggle.db import session_scope

        async with session_scope() as s2:
            acc = await s2.get(ConnectedAccount, account_id)
            if acc is not None:
                await s2.delete(acc)  # FK cascade also removes the card
        raise mm_module.MattermostTokenInvalidError("unauthorized")

    monkeypatch.setattr(mm_module.MattermostClient, "unsave_post", fake_unsave)

    await cleanup_runner.run_one_tick()

    # Card cascade-deleted with the account; no row, no crash. expire_all
    # drops the stale identity-map copies so .get hits the DB.
    shared_session.expire_all()
    assert await shared_session.get(Card, card_id) is None
    assert await shared_session.get(ConnectedAccount, account_id) is None
