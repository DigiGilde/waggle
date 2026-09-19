"""Extended cleanup-runner tests targeting branches the main suite skips.

Covers:
- `_process_one_with_account` early-return when card vanished mid-tick or
  cleanup_status changed (line 80).
- Card with no user_id -> mark failed (lines 83-88).
- Account meta missing user_id / base_url -> warning + return (lines 112-113).
- Unsafe base_url -> return (lines 116-118).
- `_resolve_post_id` raises -> "card disappeared" warning path
  (lines 129-133, 204).
- Token-invalid path with card.user_id falsy -> account update skipped
  (branch 143->147).
- Token-invalid path where the card has been flipped out of 'running' before
  the DB write completes (branch 148->158).
- 5xx path with card None / not running mid-flight (line 164).
- Success path with card None mid-flight (line 185).
- `cleanup_loop` dry-run early-return + error-swallowing + cancellation
  (lines 210-224).
"""

from __future__ import annotations

import asyncio
import os
import uuid
from datetime import UTC, datetime, timedelta

import pytest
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


# ---------- helpers --------------------------------------------------------


async def _seed_account(
    session,
    user_id: str,
    *,
    meta: dict | None = None,
    base_url: str = "https://mm.example/api/v4",
    status: str = "ok",
) -> ConnectedAccount:
    secret = os.environ["WAGGLE_SECRET_KEY"]
    if meta is None:
        meta = {"user_id": "u1", "base_url": base_url}
    account = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url=base_url,
        token_encrypted=encrypt_token("placeholder-token-12345", secret),
        status=status,
        status_detail=None,
        meta=meta,
    )
    session.add(account)
    await session.flush()
    return account


async def _seed_running_card(
    session,
    user_id: str,
    *,
    source_id: str = "p1",
    attempts: int = 0,
    account_id: str | None = None,
) -> Card:
    """Seed a card already in cleanup_status='running' as if claimed."""
    card = Card(
        user_id=user_id,
        account_id=account_id,
        source="mattermost",
        source_id=source_id,
        track="inbox",
        completed_at=datetime.now(UTC),
        position=100,
        cleanup_status="running",
        cleanup_attempts=attempts,
        cleanup_scheduled_at=None,
        source_data={"post_id": source_id, "message": "x"},
    )
    session.add(card)
    await session.flush()
    return card


async def _seed_pending_card(
    session, user_id: str, *, source_id: str = "p1", account_id: str | None = None
) -> Card:
    card = Card(
        user_id=user_id,
        account_id=account_id,
        source="mattermost",
        source_id=source_id,
        track="inbox",
        completed_at=datetime.now(UTC),
        position=100,
        cleanup_status="pending",
        cleanup_scheduled_at=datetime.now(UTC) - timedelta(seconds=1),
        source_data={"post_id": source_id, "message": "x"},
    )
    session.add(card)
    await session.flush()
    return card


# ---------- _process_one_with_account early-returns ------------------------


async def test_process_one_with_account_returns_when_card_missing(
    shared_session,
) -> None:
    """Line 80: card was deleted between phase 1 (mark running) and phase 2."""
    secret = os.environ["WAGGLE_SECRET_KEY"]
    # Should silently return without raising.
    await cleanup_runner._process_one_with_account(uuid.uuid4(), secret)


async def test_process_one_with_account_returns_when_status_not_running(
    shared_session,
    user_id,
) -> None:
    """Line 80: card.cleanup_status flipped away from 'running' before phase 2.

    Cancel-endpoint can do this only if the race-guard fails - but the early
    return is still defensive code we want to cover.
    """
    card = await _seed_pending_card(shared_session, user_id)  # status='pending'
    await shared_session.commit()

    secret = os.environ["WAGGLE_SECRET_KEY"]
    await cleanup_runner._process_one_with_account(card.id, secret)

    await shared_session.refresh(card)
    # Untouched.
    assert card.cleanup_status == "pending"


async def test_process_one_with_account_meta_missing_fields(
    shared_session,
    user_id,
) -> None:
    """Lines 112-113: meta missing user_id (mm identity) -> warning + return.

    Card stays in 'running' (nothing flipped). Subsequent ticks will not
    re-pick it because the SELECT only matches 'pending'. Real-world fix:
    user reconnects MM, which re-fills meta.
    """
    account = await _seed_account(shared_session, user_id, meta={})  # missing mm user_id
    card = await _seed_running_card(shared_session, user_id, account_id=account.id)
    await shared_session.commit()

    secret = os.environ["WAGGLE_SECRET_KEY"]
    await cleanup_runner._process_one_with_account(card.id, secret)

    await shared_session.refresh(card)
    # Untouched.
    assert card.cleanup_status == "running"
    assert card.cleanup_last_error is None


async def test_process_one_with_account_unsafe_base_url(
    shared_session,
    user_id,
    monkeypatch,
) -> None:
    """Lines 116-118: validate_base_url_safe raises ValueError -> return."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_running_card(shared_session, user_id, account_id=account.id)
    await shared_session.commit()

    def _raise(_url):
        raise ValueError("unsafe")

    monkeypatch.setattr(cleanup_runner, "validate_base_url_safe", _raise)

    secret = os.environ["WAGGLE_SECRET_KEY"]
    await cleanup_runner._process_one_with_account(card.id, secret)

    await shared_session.refresh(card)
    # Untouched: still running, no error written.
    assert card.cleanup_status == "running"
    assert card.cleanup_last_error is None


# ---------- _process_one error/edge paths ----------------------------------


async def test_process_one_card_disappeared_mid_tick(
    shared_session,
    user_id,
    monkeypatch,
) -> None:
    """Lines 129-133, 204: _resolve_post_id raises -> warn + return.

    Build a client that stubs unsave_post (should never be called), then call
    _process_one with a card_id that doesn't exist.
    """

    class _Client:
        async def unsave_post(self, user_id, post_id):  # pragma: no cover
            raise AssertionError("unsave_post should not be called for missing card")

    await cleanup_runner._process_one(_Client(), uuid.uuid4(), "u1")


async def test_token_invalid_skips_account_update_when_card_has_no_account(
    shared_session,
    user_id,
    monkeypatch,
) -> None:
    """card.account_id is None -> skip account-status update, still flip the
    card to pending+5min.
    """
    from sqlalchemy import update

    await _seed_account(shared_session, user_id)
    card = await _seed_running_card(shared_session, user_id)
    await shared_session.commit()

    await shared_session.execute(update(Card).where(Card.id == card.id).values(account_id=None))
    await shared_session.commit()

    async def fake_unsave(self, uid, pid):
        raise mm_module.MattermostTokenInvalidError("expired")

    monkeypatch.setattr(mm_module.MattermostClient, "unsave_post", fake_unsave)

    class _Client(mm_module.MattermostClient):
        def __init__(self):
            pass

    await cleanup_runner._process_one(_Client(), card.id, "u1")

    await shared_session.refresh(card)
    assert card.cleanup_status == "pending"
    assert card.cleanup_last_error == "MattermostTokenInvalidError"


async def test_token_invalid_returns_when_card_no_longer_running(
    shared_session,
    user_id,
    monkeypatch,
) -> None:
    """Branch 148->158: card.cleanup_status != 'running' inside the
    token-invalid handler. The handler only writes when it sees 'running',
    so a card that's been flipped is left alone. Status update on the
    account, however, has already happened. We force the flip via the
    fake_unsave by mutating the DB before the handler reads the card.
    """

    account = await _seed_account(shared_session, user_id)
    card = await _seed_running_card(shared_session, user_id, account_id=account.id)
    await shared_session.commit()
    cid = card.id

    async def fake_unsave(self, uid, pid):
        # Flip card out of 'running' between phase 1 and the handler write.
        from waggle.db import session_scope

        async with session_scope() as s:
            row = await s.get(Card, cid)
            row.cleanup_status = "succeeded"
        raise mm_module.MattermostTokenInvalidError("expired")

    monkeypatch.setattr(mm_module.MattermostClient, "unsave_post", fake_unsave)

    class _Client(mm_module.MattermostClient):
        def __init__(self):
            pass

    await cleanup_runner._process_one(_Client(), cid, "u1")

    await shared_session.refresh(card)
    # Status was changed mid-tick to 'succeeded'; handler must respect that.
    assert card.cleanup_status == "succeeded"


async def test_5xx_returns_when_card_no_longer_running(
    shared_session,
    user_id,
    monkeypatch,
) -> None:
    """Line 164: card flipped out of 'running' between MM call and handler."""
    import httpx

    account = await _seed_account(shared_session, user_id)
    card = await _seed_running_card(shared_session, user_id, account_id=account.id)
    await shared_session.commit()
    cid = card.id

    async def fake_unsave(self, uid, pid):
        from waggle.db import session_scope

        async with session_scope() as s:
            row = await s.get(Card, cid)
            row.cleanup_status = "failed"  # cancel-flow took over
        req = httpx.Request("POST", "https://stub/x")
        resp = httpx.Response(500, request=req)
        raise httpx.HTTPStatusError("boom", request=req, response=resp)

    monkeypatch.setattr(mm_module.MattermostClient, "unsave_post", fake_unsave)

    class _Client(mm_module.MattermostClient):
        def __init__(self):
            pass

    await cleanup_runner._process_one(_Client(), cid, "u1")

    await shared_session.refresh(card)
    # Untouched after we forced 'failed'.
    assert card.cleanup_status == "failed"
    assert card.cleanup_attempts == 0


async def test_success_returns_when_card_disappeared(
    shared_session,
    user_id,
    monkeypatch,
) -> None:
    """Line 185: success path, but card was deleted before the success write."""
    from sqlalchemy import delete

    account = await _seed_account(shared_session, user_id)
    card = await _seed_running_card(shared_session, user_id, account_id=account.id)
    await shared_session.commit()
    cid = card.id

    async def fake_unsave(self, uid, pid):
        # Delete the card row mid-tick.
        from waggle.db import session_scope

        async with session_scope() as s:
            await s.execute(delete(Card).where(Card.id == cid))
        # success - returns None

    monkeypatch.setattr(mm_module.MattermostClient, "unsave_post", fake_unsave)

    class _Client(mm_module.MattermostClient):
        def __init__(self):
            pass

    # Should not raise.
    await cleanup_runner._process_one(_Client(), cid, "u1")


# ---------- _resolve_post_id direct test -----------------------------------


async def test_resolve_post_id_raises_for_missing_card(shared_session) -> None:
    """Line 204."""
    with pytest.raises(cleanup_runner._PostIDLookupError):
        await cleanup_runner._resolve_post_id(uuid.uuid4())


async def test_no_account_via_full_tick(shared_session, user_id) -> None:
    """Cover the 'account is None' branch (no account at all).

    This complements the existing test_tick_no_account_marks_failed in the
    main suite by going through run_one_tick with an account that *is*
    rejected via account.status != 'ok'.
    """
    account = await _seed_account(shared_session, user_id, status="expired")
    card = await _seed_pending_card(shared_session, user_id, account_id=account.id)
    await shared_session.commit()

    await cleanup_runner.run_one_tick()

    await shared_session.refresh(card)
    assert card.cleanup_status == "failed"
    assert card.cleanup_last_error == "no MM account"


# ---------- cleanup_loop ---------------------------------------------------


async def test_cleanup_loop_disabled_when_dry_run_set(monkeypatch) -> None:
    """Lines 210-212."""
    from waggle.config import get_settings

    monkeypatch.setenv("WAGGLE_DRY_RUN", "1")
    get_settings.cache_clear()
    try:
        await asyncio.wait_for(cleanup_runner.cleanup_loop(), timeout=2.0)
    finally:
        get_settings.cache_clear()


async def test_cleanup_loop_swallows_tick_error_and_responds_to_cancel(
    monkeypatch,
    tmp_path,
) -> None:
    """Lines 213-224: enter loop, tick raises -> caught, sleep -> cancellation."""
    from waggle.config import get_settings

    monkeypatch.setenv("WAGGLE_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("WAGGLE_DRY_RUN", "0")
    monkeypatch.setenv("WAGGLE_ALLOWED_ORIGINS", "http://localhost:5173")
    get_settings.cache_clear()
    reset_engine_for_tests()

    tick_calls = {"n": 0}

    async def boom_tick():
        tick_calls["n"] += 1
        raise RuntimeError("tick boom")

    monkeypatch.setattr(cleanup_runner, "_process_due_cards", boom_tick)
    monkeypatch.setattr(cleanup_runner, "CLEANUP_TICK_SECONDS", 0)

    task = asyncio.create_task(cleanup_runner.cleanup_loop())
    for _ in range(50):
        await asyncio.sleep(0)
        if tick_calls["n"] >= 1:
            break
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert tick_calls["n"] >= 1
    get_settings.cache_clear()
    reset_engine_for_tests()


async def test_cleanup_loop_propagates_cancel_during_tick(monkeypatch, tmp_path) -> None:
    """Line 218: tick raises CancelledError -> re-raised."""
    from waggle.config import get_settings

    monkeypatch.setenv("WAGGLE_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("WAGGLE_DRY_RUN", "0")
    monkeypatch.setenv("WAGGLE_ALLOWED_ORIGINS", "http://localhost:5173")
    get_settings.cache_clear()
    reset_engine_for_tests()

    async def cancelling_tick():
        raise asyncio.CancelledError

    monkeypatch.setattr(cleanup_runner, "_process_due_cards", cancelling_tick)
    monkeypatch.setattr(cleanup_runner, "CLEANUP_TICK_SECONDS", 0)

    with pytest.raises(asyncio.CancelledError):
        await cleanup_runner.cleanup_loop()

    get_settings.cache_clear()
    reset_engine_for_tests()


async def test_no_account_with_card_flipped_mid_tick(
    shared_session,
    user_id,
    monkeypatch,
) -> None:
    """Branch 100->105: account-rejection path, but the card has been flipped
    out of 'running' by another writer before phase-2's re-fetch. We
    monkeypatch session_scope inside cleanup_runner to mutate the card on
    the second open. Easier: have an account with status='expired' and use
    a `_seed_running_card` then patch the runner's session_scope at the
    correct call.

    Simpler approach: place a card in cleanup_status='running' (so phase-1
    SELECT does NOT pick it up - it filters on 'pending'), then call
    _process_one_with_account directly while pre-flipping the row to
    'failed' between the account-load (phase B) and the re-open (phase C).
    """
    from sqlalchemy import update

    # Set up: account with status='expired', card in 'running'.
    account = await _seed_account(shared_session, user_id, status="expired")
    card = await _seed_running_card(shared_session, user_id, account_id=account.id)
    await shared_session.commit()
    cid = card.id

    # Force card.cleanup_status to 'failed' BEFORE _process_one_with_account
    # opens its third session_scope (the no-account branch). We do this by
    # patching session_scope inside cleanup_runner so the third call mutates
    # first.
    real_session_scope = cleanup_runner.session_scope
    call_n = {"n": 0}
    import contextlib

    @contextlib.asynccontextmanager
    async def patched(*args, **kwargs):
        call_n["n"] += 1
        if call_n["n"] == 3:
            # Just before the no-account session opens, flip status.
            async with real_session_scope() as s:
                await s.execute(update(Card).where(Card.id == cid).values(cleanup_status="failed"))
        async with real_session_scope(*args, **kwargs) as s:
            yield s

    monkeypatch.setattr(cleanup_runner, "session_scope", patched)

    secret = os.environ["WAGGLE_SECRET_KEY"]
    await cleanup_runner._process_one_with_account(cid, secret)

    await shared_session.refresh(card)
    # Card was already flipped to 'failed' so the no-account branch leaves
    # cleanup_last_error untouched (it would have set "no MM account").
    assert card.cleanup_status == "failed"
    assert card.cleanup_last_error is None


# ---------- audit_purge_loop -----------------------------------------------


async def test_audit_purge_loop_runs_once_and_cancels(
    monkeypatch,
    tmp_path,
) -> None:
    """audit_purge_loop fires the purge, logs, then waits. Cancel stops it cleanly."""
    from waggle.config import get_settings
    from waggle.db import reset_engine_for_tests

    monkeypatch.setenv("WAGGLE_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("WAGGLE_AUDIT_RETENTION_DAYS", "90")
    monkeypatch.setenv("WAGGLE_ALLOWED_ORIGINS", "http://localhost:5173")
    get_settings.cache_clear()
    reset_engine_for_tests()

    from waggle.db import get_engine
    from waggle.models import Base

    schema = schema_name()
    engine = get_engine()
    async with engine.begin() as conn:
        await conn.execute(text(f'CREATE SCHEMA IF NOT EXISTS "{schema}"'))
        await conn.run_sync(Base.metadata.create_all)

    purge_calls = {"n": 0}
    real_purge = cleanup_runner.purge_old_audit_events

    async def counting_purge(session, retention_days, utility_retention_days):
        purge_calls["n"] += 1
        return await real_purge(session, retention_days, utility_retention_days)

    sync_purge_calls = {"n": 0}
    real_sync_purge = cleanup_runner.purge_old_sync_logs

    async def counting_sync_purge(session, retention_days):
        sync_purge_calls["n"] += 1
        return await real_sync_purge(session, retention_days)

    monkeypatch.setattr(cleanup_runner, "purge_old_audit_events", counting_purge)
    monkeypatch.setattr(cleanup_runner, "purge_old_sync_logs", counting_sync_purge)
    monkeypatch.setattr(cleanup_runner, "AUDIT_PURGE_INTERVAL_SECONDS", 0)

    task = asyncio.create_task(cleanup_runner.audit_purge_loop())
    # Wait for two iterations so the first iteration's commit + log lines have
    # cycled through the event loop before we cancel; one iteration only
    # guarantees the purge-callable ran but races with the post-call commit.
    # Real sleep (vs sleep(0)) yields enough time for the IO-bound commit.
    for _ in range(200):
        await asyncio.sleep(0.005)
        if purge_calls["n"] >= 2:
            break
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert purge_calls["n"] >= 2
    # sync_logs are pruned in the same tick, right after the audit purge.
    assert sync_purge_calls["n"] >= 1

    async with engine.begin() as conn:
        await conn.execute(text(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE'))
    await engine.dispose()
    reset_engine_for_tests()
    get_settings.cache_clear()


async def test_purge_old_sync_logs_removes_only_stale_rows(shared_session, user_id) -> None:
    # This file's own user_id fixture builds on shared_session, so the rows
    # must go through the same session or the FK cannot see the user.
    from sqlalchemy import select

    from waggle.models.base import utcnow
    from waggle.models.sync_log import SyncJobType, SyncLog
    from waggle.services.sync_service import purge_old_sync_logs

    stale = SyncLog(
        provider="mattermost",
        job_type=SyncJobType.SYNC_POLL,
        user_id=user_id,
        started_at=utcnow() - timedelta(days=100),
    )
    fresh = SyncLog(provider="mattermost", job_type=SyncJobType.SYNC_POLL, user_id=user_id)
    shared_session.add_all([stale, fresh])
    await shared_session.flush()

    deleted = await purge_old_sync_logs(shared_session, 90)
    assert deleted == 1
    remaining = (await shared_session.execute(select(SyncLog.id))).scalars().all()
    assert remaining == [fresh.id]


async def test_audit_purge_loop_swallows_error_and_continues(
    monkeypatch,
    tmp_path,
) -> None:
    """Exceptions in the purge are logged + swallowed; loop continues until cancel."""
    from waggle.config import get_settings
    from waggle.db import reset_engine_for_tests

    monkeypatch.setenv("WAGGLE_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("WAGGLE_AUDIT_RETENTION_DAYS", "90")
    monkeypatch.setenv("WAGGLE_ALLOWED_ORIGINS", "http://localhost:5173")
    get_settings.cache_clear()
    reset_engine_for_tests()

    boom_calls = {"n": 0}

    async def boom_purge(session, retention_days, utility_retention_days):
        boom_calls["n"] += 1
        raise RuntimeError("purge boom")

    monkeypatch.setattr(cleanup_runner, "purge_old_audit_events", boom_purge)
    monkeypatch.setattr(cleanup_runner, "AUDIT_PURGE_INTERVAL_SECONDS", 0)

    task = asyncio.create_task(cleanup_runner.audit_purge_loop())
    # Two iterations: ensures the first exception's log.exception (the
    # uncovered branch) has cycled through before we cancel.
    for _ in range(200):
        await asyncio.sleep(0.005)
        if boom_calls["n"] >= 2:
            break
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert boom_calls["n"] >= 2

    reset_engine_for_tests()
    get_settings.cache_clear()


async def test_run_audit_purge_once_returns_deleted_count(
    monkeypatch,
    tmp_path,
) -> None:
    """run_audit_purge_once() returns the number of rows deleted."""
    from waggle.config import get_settings
    from waggle.db import get_engine, get_session_factory, reset_engine_for_tests
    from waggle.models import Base

    monkeypatch.setenv("WAGGLE_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("WAGGLE_AUDIT_RETENTION_DAYS", "90")
    get_settings.cache_clear()
    reset_engine_for_tests()

    schema = schema_name()
    engine = get_engine()
    async with engine.begin() as conn:
        await conn.execute(text(f'CREATE SCHEMA IF NOT EXISTS "{schema}"'))
        await conn.run_sync(Base.metadata.create_all)

    # Seed one stale event.
    from datetime import timedelta

    from waggle.models import AuditEvent
    from waggle.models.base import utcnow

    factory = get_session_factory()
    async with factory() as s:
        s.add(AuditEvent(event_type="data_export", occurred_at=utcnow() - timedelta(days=100)))
        await s.commit()

    deleted = await cleanup_runner.run_audit_purge_once()
    assert deleted == 1

    async with engine.begin() as conn:
        await conn.execute(text(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE'))
    await engine.dispose()
    reset_engine_for_tests()
    get_settings.cache_clear()


# ---------------------------------------------------------------------------
# Orphan attachment sweep
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_orphan_file_sweep_reaps_only_old_unreferenced_refs(
    monkeypatch,
    tmp_path,
) -> None:
    """A parked ref that no row holds and that is older than the TTL is deleted.

    A young orphan is spared (its draft-save may not have run yet), and a ref a draft
    still holds is spared regardless of age.
    """
    from waggle.config import get_settings
    from waggle.db import get_engine, get_session_factory, reset_engine_for_tests
    from waggle.models import Base, Card, OutgoingPost, User
    from waggle.models.outgoing_post import OutgoingState
    from waggle.services import outgoing_files

    monkeypatch.setenv("WAGGLE_DATA_DIR", str(tmp_path))
    get_settings.cache_clear()
    reset_engine_for_tests()

    schema = schema_name()
    engine = get_engine()
    async with engine.begin() as conn:
        await conn.execute(text(f'CREATE SCHEMA IF NOT EXISTS "{schema}"'))
        await conn.run_sync(Base.metadata.create_all)

    factory = get_session_factory()
    async with factory() as s:
        user = User(oidc_sub="sweep-sub", email="s@example.com", terms_version=1)
        s.add(user)
        await s.flush()
        # A ref a draft still holds.
        held = outgoing_files.store_upload(
            user_id=user.id, filename="held.txt", content=b"keep", mime="text/plain"
        )
        card = Card(
            user_id=user.id,
            source="mattermost",
            source_id="p-sweep",
            track="inbox",
            position=1,
            source_data={},
        )
        s.add(card)
        await s.flush()
        s.add(
            OutgoingPost(
                user_id=user.id,
                card_id=card.id,
                state=OutgoingState.DRAFT,
                content="draft",
                files=[{"ref": held.ref, "name": "held.txt", "mime": "text/plain", "size": 4}],
            )
        )
        await s.commit()

    old_orphan = outgoing_files.store_upload(
        user_id="sweep-sub-user", filename="old.txt", content=b"gone", mime="text/plain"
    )
    young_orphan = outgoing_files.store_upload(
        user_id="sweep-sub-user", filename="young.txt", content=b"stay", mime="text/plain"
    )

    from pathlib import Path

    outgoing = Path(tmp_path) / "outgoing-files"
    real_now = (outgoing / young_orphan.ref).stat().st_mtime
    # Rewind old_orphan's mtime 8 days so only it crosses the 7-day TTL.
    eight_days = 8 * 86400
    os.utime(outgoing / old_orphan.ref, (real_now - eight_days, real_now - eight_days))

    removed = await cleanup_runner.run_orphan_file_sweep_once(now=real_now)

    assert removed == 1
    # old orphan gone, young orphan and held ref survive
    assert outgoing_files.stat_ref(young_orphan.ref, "sweep-sub-user").ref == young_orphan.ref
    with pytest.raises(outgoing_files.FileNotFoundLocalError):
        outgoing_files.stat_ref(old_orphan.ref, "sweep-sub-user")

    async with engine.begin() as conn:
        await conn.execute(text(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE'))
    await engine.dispose()
    reset_engine_for_tests()


@pytest.mark.asyncio
async def test_orphan_file_sweep_removes_an_ownerless_dir(monkeypatch, tmp_path) -> None:
    """A stale dir whose .meta.json lost its owner is still reaped (no owner to scope to)."""
    import json

    from waggle.config import get_settings
    from waggle.db import get_engine, reset_engine_for_tests
    from waggle.models import Base
    from waggle.services import outgoing_files

    monkeypatch.setenv("WAGGLE_DATA_DIR", str(tmp_path))
    get_settings.cache_clear()
    reset_engine_for_tests()
    schema = schema_name()
    engine = get_engine()
    async with engine.begin() as conn:
        await conn.execute(text(f'CREATE SCHEMA IF NOT EXISTS "{schema}"'))
        await conn.run_sync(Base.metadata.create_all)

    from pathlib import Path

    stored = outgoing_files.store_upload(
        user_id="u", filename="x.txt", content=b"x", mime="text/plain"
    )
    ref_dir = Path(tmp_path) / "outgoing-files" / stored.ref
    meta_path = ref_dir / ".meta.json"
    meta = json.loads(meta_path.read_text())
    del meta["user_id"]
    meta_path.write_text(json.dumps(meta))

    now = ref_dir.stat().st_mtime + 8 * 86400
    removed = await cleanup_runner.run_orphan_file_sweep_once(now=now)

    assert removed == 1
    assert not ref_dir.is_dir()
    async with engine.begin() as conn:
        await conn.execute(text(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE'))
    await engine.dispose()
    reset_engine_for_tests()


@pytest.mark.asyncio
async def test_orphan_file_sweep_loop_swallows_error_and_continues(
    monkeypatch,
) -> None:
    """An error in the sweep is logged and swallowed; the loop runs on until cancel."""
    boom_calls = {"n": 0}

    async def boom_sweep(now=None):
        boom_calls["n"] += 1
        raise RuntimeError("sweep boom")

    monkeypatch.setattr(cleanup_runner, "run_orphan_file_sweep_once", boom_sweep)
    monkeypatch.setattr(cleanup_runner, "ORPHAN_SWEEP_INTERVAL_SECONDS", 0)

    task = asyncio.create_task(cleanup_runner.orphan_file_sweep_loop())
    for _ in range(200):
        await asyncio.sleep(0.005)
        if boom_calls["n"] >= 2:
            break
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert boom_calls["n"] >= 2


def test_sweep_orphans_skips_a_dir_that_vanishes_mid_walk(monkeypatch, tmp_path) -> None:
    """A ref dir removed between listing and stat() is skipped, not crashed on."""
    from pathlib import Path

    from waggle.config import get_settings
    from waggle.services import outgoing_files

    monkeypatch.setenv("WAGGLE_DATA_DIR", str(tmp_path))
    get_settings.cache_clear()

    stored = outgoing_files.store_upload(
        user_id="u", filename="a.txt", content=b"x", mime="text/plain"
    )
    ref_dir = Path(tmp_path) / "outgoing-files" / stored.ref

    real_stat = Path.stat

    def racing_stat(self, *args, **kwargs):
        if self == ref_dir:
            raise OSError("vanished")
        return real_stat(self, *args, **kwargs)

    monkeypatch.setattr(Path, "stat", racing_stat)
    # now far in the future so age would otherwise cross the TTL.
    removed = outgoing_files.sweep_orphans(set(), 0.0, 10_000_000_000.0)
    assert removed == 0


@pytest.mark.asyncio
async def test_orphan_file_sweep_loop_logs_success_then_reraises_on_cancel(
    monkeypatch,
) -> None:
    """One full iteration logs its result; a cancel mid-sweep then propagates.

    The first sweep returns normally so the success-log line runs. The second blocks
    so we can cancel while the loop is suspended *inside* the sweep - the only way the
    CancelledError arm of the try is reached (a cancel during the sleep would raise
    outside the try and skip it).
    """
    calls = {"n": 0}
    second_started = asyncio.Event()

    async def sweep(now=None):
        calls["n"] += 1
        if calls["n"] >= 2:
            second_started.set()
            await asyncio.Event().wait()  # never resolves; we cancel it
        return 0

    monkeypatch.setattr(cleanup_runner, "run_orphan_file_sweep_once", sweep)
    monkeypatch.setattr(cleanup_runner, "ORPHAN_SWEEP_INTERVAL_SECONDS", 0)

    task = asyncio.create_task(cleanup_runner.orphan_file_sweep_loop())
    await second_started.wait()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert calls["n"] >= 2
