"""Integration tests for the scheduled-posts tick-loop."""

from __future__ import annotations

import os
import uuid
from datetime import UTC, datetime, timedelta

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import select, text

from tests.conftest import test_schema_name as schema_name
from waggle.crypto import encrypt_token
from waggle.db import get_session_factory, reset_engine_for_tests
from waggle.integrations import mattermost as mm_module
from waggle.integrations.mattermost import MMFileUploaded, MMPost
from waggle.models import Base, Card, ConnectedAccount, OutgoingPost
from waggle.models.audit_event import AuditEvent
from waggle.models.outgoing_post import CancellationReason, OutgoingDestination, OutgoingState
from waggle.services import outgoing_files, scheduled_runner


@pytest_asyncio.fixture
async def shared_session(tmp_path, monkeypatch):
    """Engine + session shared across the runner's own session_scope() calls.

    Same pattern as test_cleanup_runner.shared_session.
    """
    monkeypatch.setenv("WAGGLE_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("WAGGLE_ALLOWED_ORIGINS", "http://localhost:5173")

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
        meta={"user_id": "u1", "base_url": "https://mm.example/api/v4"},
    )
    session.add(account)
    await session.flush()
    return account


async def _seed_card(
    session, user_id: str, source_id: str = "p-card", *, account_id: str | None = None
) -> Card:
    card = Card(
        user_id=user_id,
        account_id=account_id,
        source="mattermost",
        source_id=source_id,
        track="todo",
        position=100,
        thread_root_id=source_id,
        source_data={"channel_id": "chan-1"},
    )
    session.add(card)
    await session.flush()
    return card


async def _seed_op(
    session,
    card,
    *,
    state: str = OutgoingState.SCHEDULED,
    scheduled_at: datetime | None = None,
    content: str = "msg",
    sequence: int = 0,
    abort_on_thread_change: bool = False,
    thread_baseline=None,
    files=None,
    sending_attempts: int = 0,
) -> OutgoingPost:
    op = OutgoingPost(
        card_id=card.id,
        user_id=card.user_id,
        account_id=card.account_id,
        state=state,
        content=content,
        scheduled_at=scheduled_at or (datetime.now(UTC) - timedelta(seconds=1)),
        sequence=sequence,
        abort_on_thread_change=abort_on_thread_change,
        thread_baseline=thread_baseline,
        files=files or [],
        sending_attempts=sending_attempts,
    )
    session.add(op)
    await session.flush()
    return op


def _install_create_post_stub(
    monkeypatch,
    *,
    post_id: str = "post-1",
    error: Exception | None = None,
    seen: dict | None = None,
):
    async def fake_create(
        self, *, channel_id, message, root_id=None, file_ids=None, pending_post_id=None, marker=None
    ):
        if seen is not None:
            seen["pending_post_id"] = pending_post_id
            seen["marker"] = marker
            seen["root_id"] = root_id
            seen["channel_id"] = channel_id
        if error is not None:
            raise error
        return MMPost(
            id=post_id,
            channel_id=channel_id,
            user_id="u1",
            message=message,
            create_at_ms=int(datetime.now(UTC).timestamp() * 1000),
            root_id=root_id or "",
            update_at_ms=int(datetime.now(UTC).timestamp() * 1000),
        )

    monkeypatch.setattr(mm_module.MattermostClient, "create_post", fake_create)


def _install_find_stub(
    monkeypatch,
    *,
    found: str | None = None,
    error: BaseException | None = None,
    seen: dict | None = None,
):
    async def fake_find(self, channel_id, marker, *, since):
        if seen is not None:
            seen.update(marker=marker, since=since)
        if error is not None:
            raise error
        if found is None:
            return None
        return MMPost(
            id=found,
            channel_id=channel_id,
            user_id="u1",
            message="msg",
            create_at_ms=1,
            root_id=None,
        )

    monkeypatch.setattr(mm_module.MattermostClient, "find_marked_post", fake_find)


def _install_upload_file_stub(monkeypatch, *, file_id: str = "file-x"):
    async def fake_upload(self, *, channel_id, filename, content):
        return MMFileUploaded(id=file_id, name=filename, mime_type="text/plain", size=len(content))

    monkeypatch.setattr(mm_module.MattermostClient, "upload_file", fake_upload)


def _install_get_thread_stub(monkeypatch, thread_payload: dict):
    async def fake_thread(self, post_id):
        return thread_payload

    monkeypatch.setattr(mm_module.MattermostClient, "get_thread", fake_thread)


# ---------- Happy paths ----------------------------------------------------


async def test_due_row_is_sent(shared_session, user_id, monkeypatch) -> None:
    """scheduled_at in the past -> create_post called -> state=sent."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    op = await _seed_op(shared_session, card, content="hello")
    await shared_session.commit()

    _install_create_post_stub(monkeypatch, post_id="p-sent")

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.SENT
    assert op.sent_post_id == "p-sent"
    assert op.sent_at is not None
    # Default: card untouched after send (track stays todo, no completed_at).
    await shared_session.refresh(card)
    assert card.track == "todo"
    assert card.completed_at is None


async def test_a_channel_destined_row_sends_without_a_thread_root(
    shared_session, user_id, monkeypatch
) -> None:
    """destination=channel posts at channel level, into the card's channel."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    card.source_data = {"channel_id": "chan-van-kaart"}
    op = OutgoingPost(
        card_id=card.id,
        user_id=card.user_id,
        account_id=card.account_id,
        state=OutgoingState.SCHEDULED,
        destination=OutgoingDestination.CHANNEL,
        content="in het kanaal",
        scheduled_at=datetime.now(UTC) - timedelta(seconds=1),
    )
    shared_session.add(op)
    await shared_session.commit()

    seen: dict = {}
    _install_create_post_stub(monkeypatch, post_id="p-chan", seen=seen)

    await scheduled_runner.run_one_tick()

    assert seen["root_id"] is None
    assert seen["channel_id"] == "chan-van-kaart"
    await shared_session.refresh(op)
    assert op.state == OutgoingState.SENT


async def test_mark_card_done_on_send_transitions_card(
    shared_session, user_id, monkeypatch
) -> None:
    """Todo cards with mark_card_done_on_send=True get completed_at set
    with cleanup_status='pending' after successful send."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    op = OutgoingPost(
        card_id=card.id,
        user_id=card.user_id,
        account_id=card.account_id,
        state=OutgoingState.SCHEDULED,
        content="x",
        scheduled_at=datetime.now(UTC) - timedelta(seconds=1),
        mark_card_done_on_send=True,
    )
    shared_session.add(op)
    await shared_session.commit()

    _install_create_post_stub(monkeypatch, post_id="p-mark-done")
    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    await shared_session.refresh(card)
    assert op.state == OutgoingState.SENT
    assert card.completed_at is not None
    assert card.cleanup_status == "pending"
    assert card.cleanup_scheduled_at is not None


@pytest.mark.parametrize(
    ("minutes_ago", "state"), [(1, OutgoingState.SENDING), (3, OutgoingState.SCHEDULED)]
)
async def test_a_send_interrupted_before_the_handover_is_retried(
    shared_session, user_id, monkeypatch, minutes_ago, state
) -> None:
    """Claimed but never handed to Mattermost: nothing to look for, so try again."""
    card = await _seed_card(shared_session, user_id)
    op = await _seed_op(shared_session, card, state=OutgoingState.SENDING)
    op.updated_at = datetime.now(UTC) - timedelta(minutes=minutes_ago)
    await shared_session.commit()

    _install_find_stub(monkeypatch, error=AssertionError("nothing was sent"))
    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == state


async def test_mark_card_done_on_send_marks_reading_list_as_read(
    shared_session, user_id, monkeypatch
) -> None:
    """Reading-list cards: same flag sets completed_at and queues the MM unsave,
    mirroring the manual 'Markeer als gelezen' action."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    card.track = "reading_list"
    op = OutgoingPost(
        card_id=card.id,
        user_id=card.user_id,
        account_id=card.account_id,
        state=OutgoingState.SCHEDULED,
        content="x",
        scheduled_at=datetime.now(UTC) - timedelta(seconds=1),
        mark_card_done_on_send=True,
    )
    shared_session.add(op)
    await shared_session.commit()

    _install_create_post_stub(monkeypatch, post_id="p-read")
    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    await shared_session.refresh(card)
    assert op.state == OutgoingState.SENT
    assert card.track == "reading_list"
    assert card.completed_at is not None
    assert card.cleanup_status == "pending"
    assert card.cleanup_scheduled_at is not None
    snap = card.cleanup_undo_state
    assert snap["was_reading_list_unread"] is True


async def test_future_row_is_not_picked_up(shared_session, user_id, monkeypatch) -> None:
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    op = await _seed_op(shared_session, card, scheduled_at=datetime.now(UTC) + timedelta(hours=1))
    await shared_session.commit()

    _install_create_post_stub(monkeypatch)
    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.SCHEDULED


async def test_no_account_marks_failed_token_expired(shared_session, user_id, monkeypatch) -> None:
    card = await _seed_card(shared_session, user_id)
    op = await _seed_op(shared_session, card)
    await shared_session.commit()

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.FAILED
    assert op.cancellation_reason == CancellationReason.TOKEN_EXPIRED


# ---------- Failure paths ---------------------------------------------------


async def test_token_invalid_marks_failed(shared_session, user_id, monkeypatch) -> None:
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    op = await _seed_op(shared_session, card)
    await shared_session.commit()

    _install_create_post_stub(
        monkeypatch, error=mm_module.MattermostTokenInvalidError("unauthorized")
    )
    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.FAILED
    assert op.cancellation_reason == CancellationReason.TOKEN_EXPIRED


async def test_transient_failure_retries_with_backoff(shared_session, user_id, monkeypatch) -> None:
    """5xx-class error: row goes back to scheduled with a future scheduled_at,
    sending_attempts incremented."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    op = await _seed_op(shared_session, card)
    await shared_session.commit()

    _install_create_post_stub(
        monkeypatch, error=mm_module.MattermostError("create_post failed: HTTP 503")
    )
    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.SCHEDULED
    assert op.sending_attempts == 1
    assert op.last_error == "create_post failed: HTTP 503"
    # scheduled_at moved into the future
    assert op.scheduled_at > datetime.now(UTC)


@pytest.mark.parametrize(
    ("earlier_attempts", "minutes"), [(0, 1), (1, 2), (2, 5), (3, 15), (4, 60)]
)
async def test_each_retry_waits_longer(
    shared_session, user_id, monkeypatch, earlier_attempts, minutes
) -> None:
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    op = await _seed_op(shared_session, card, sending_attempts=earlier_attempts)
    await shared_session.commit()

    _install_create_post_stub(
        monkeypatch, error=mm_module.MattermostError("create_post failed: HTTP 503")
    )
    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.SCHEDULED
    wait = op.scheduled_at - op.last_attempt_at
    assert abs(wait - timedelta(minutes=minutes)) < timedelta(seconds=5)


async def test_permanent_failure_marks_failed_with_dutch_reason(
    shared_session, user_id, monkeypatch
) -> None:
    """A 403 (permanent) fails the row immediately with a Dutch reason and keeps
    the sanitized technical string in last_error - no retry is consumed."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    op = await _seed_op(shared_session, card)
    await shared_session.commit()

    _install_create_post_stub(
        monkeypatch,
        error=mm_module.MattermostError("create_post failed: HTTP 403", status_code=403),
    )
    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.FAILED
    assert op.cancellation_detail == "Geen toegang tot dit kanaal (of je mag hier niet posten)."
    assert op.last_error == "create_post failed: HTTP 403"
    assert op.sending_attempts == 0  # permanent errors do not consume a retry


async def test_transient_5xx_with_status_retries(shared_session, user_id, monkeypatch) -> None:
    """A 500 (transient, carrying a status_code) still takes the backoff path."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    op = await _seed_op(shared_session, card)
    await shared_session.commit()

    _install_create_post_stub(
        monkeypatch,
        error=mm_module.MattermostError("create_post failed: HTTP 500", status_code=500),
    )
    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.SCHEDULED
    assert op.sending_attempts == 1


@pytest.mark.parametrize(
    "error",
    [
        httpx.ReadTimeout("read timed out"),
        httpx.RemoteProtocolError("connection reset"),
    ],
)
async def test_a_lost_response_leaves_the_row_sending(
    shared_session, user_id, monkeypatch, error
) -> None:
    """Mattermost may have the post, so nothing is sent again until we looked."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    op = await _seed_op(shared_session, card)
    await shared_session.commit()

    seen: dict = {}
    _install_create_post_stub(monkeypatch, error=error, seen=seen)
    _install_find_stub(monkeypatch, error=AssertionError("too soon to look"))
    await scheduled_runner.run_one_tick()
    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.SENDING
    assert op.last_attempt_at is not None
    assert op.last_error is not None
    assert seen["marker"] == str(op.id)


async def _seed_cut_off_op(session, user_id, *, minutes_ago: int, **kwargs) -> OutgoingPost:
    account = await _seed_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=account.id)
    op = await _seed_op(session, card, state=OutgoingState.SENDING, **kwargs)
    op.last_attempt_at = datetime.now(UTC) - timedelta(minutes=minutes_ago)
    op.last_error = "ReadTimeout"
    await session.commit()
    return op


async def test_a_cut_off_send_that_arrived_is_marked_sent(
    shared_session, user_id, monkeypatch
) -> None:
    op = await _seed_cut_off_op(shared_session, user_id, minutes_ago=3)
    handed_over_at = op.last_attempt_at
    seen: dict = {}
    _install_create_post_stub(monkeypatch, error=AssertionError("would post twice"))
    _install_find_stub(monkeypatch, found="p-arrived", seen=seen)
    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.SENT
    assert op.sent_post_id == "p-arrived"
    assert op.last_error is None
    assert seen["marker"] == str(op.id)
    assert seen["since"] < handed_over_at


async def test_a_cut_off_send_that_did_not_arrive_is_retried(
    shared_session, user_id, monkeypatch
) -> None:
    op = await _seed_cut_off_op(shared_session, user_id, minutes_ago=3)
    _install_find_stub(monkeypatch, found=None)
    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.SCHEDULED
    assert op.sending_attempts == 1
    assert op.scheduled_at > datetime.now(UTC)
    assert op.last_error == "ReadTimeout"


@pytest.mark.parametrize(
    ("minutes_ago", "state"), [(59, OutgoingState.SENDING), (61, OutgoingState.FAILED)]
)
async def test_a_send_we_cannot_check_waits_an_hour_before_it_fails(
    shared_session, user_id, monkeypatch, minutes_ago, state
) -> None:
    op = await _seed_cut_off_op(shared_session, user_id, minutes_ago=minutes_ago)
    _install_create_post_stub(monkeypatch, error=AssertionError("would post blindly"))
    _install_find_stub(monkeypatch, error=httpx.ConnectError("down"))
    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == state
    if state == OutgoingState.FAILED:
        assert op.cancellation_detail == scheduled_runner._DELIVERY_UNCERTAIN_DETAIL


async def test_a_send_whose_account_is_gone_waits_too(shared_session, user_id, monkeypatch) -> None:
    op = await _seed_cut_off_op(shared_session, user_id, minutes_ago=3)
    account = await shared_session.get(ConnectedAccount, op.account_id)
    account.status = "expired"
    await shared_session.commit()
    _install_find_stub(monkeypatch, error=AssertionError("no client to ask with"))
    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.SENDING


async def test_a_row_settled_during_the_upload_is_not_handed_over(
    shared_session, user_id, monkeypatch
) -> None:
    """Another process can settle the row while this one is still uploading."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    op = await _seed_op(shared_session, card)
    await shared_session.commit()

    async def settle_meanwhile(*_args):
        await scheduled_runner._settle_retry(op.id, "elsewhere")
        return []

    monkeypatch.setattr(scheduled_runner, "_upload_files_for_post", settle_meanwhile)
    seen: dict = {}
    _install_create_post_stub(monkeypatch, seen=seen)
    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.SCHEDULED
    assert seen == {}


async def test_checking_a_row_that_is_gone_does_nothing(shared_session) -> None:
    await scheduled_runner._check_delivery(uuid.uuid4())


async def test_connect_error_still_retries(shared_session, user_id, monkeypatch) -> None:
    """A connect-phase failure never reached MM, so the plain backoff retry
    stays safe and the row goes back to scheduled."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    op = await _seed_op(shared_session, card)
    await shared_session.commit()

    _install_create_post_stub(monkeypatch, error=httpx.ConnectError("connection refused"))
    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.SCHEDULED
    assert op.sending_attempts == 1


async def test_claim_skips_row_cancelled_after_select(shared_session, user_id, monkeypatch) -> None:
    """A cancel that commits between the runner's SELECT and its claim UPDATE
    wins: the conditional UPDATE matches 0 rows, the row stays cancelled and
    nothing is sent."""
    from waggle.db import session_scope

    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    op = await _seed_op(shared_session, card)
    await shared_session.commit()

    real_try_claim = scheduled_runner._try_claim

    async def cancel_then_claim(s, op_id):
        # Simulate the user cancel committing in its own transaction mid-claim.
        async with session_scope() as s2:
            row = await s2.get(OutgoingPost, op_id)
            row.state = OutgoingState.CANCELLED
        return await real_try_claim(s, op_id)

    monkeypatch.setattr(scheduled_runner, "_try_claim", cancel_then_claim)

    seen: dict = {}
    _install_create_post_stub(monkeypatch, seen=seen)
    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.CANCELLED  # not overwritten back to sending
    assert "pending_post_id" not in seen  # create_post never called


async def test_runner_passes_op_id_as_pending_post_id(shared_session, user_id, monkeypatch) -> None:
    """The runner sends with pending_post_id = the row id, so a fast re-send after
    an interrupted attempt dedupes at Mattermost instead of double-posting."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    op = await _seed_op(shared_session, card, content="hi")
    await shared_session.commit()

    seen: dict = {}
    _install_create_post_stub(monkeypatch, post_id="p-x", seen=seen)
    await scheduled_runner.run_one_tick()
    assert seen["pending_post_id"] == str(op.id)


async def test_max_attempts_marks_failed(shared_session, user_id, monkeypatch) -> None:
    """The attempt after the last delay fails the row instead of backing off."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    op = OutgoingPost(
        card_id=card.id,
        user_id=card.user_id,
        account_id=card.account_id,
        state=OutgoingState.SCHEDULED,
        content="x",
        scheduled_at=datetime.now(UTC) - timedelta(seconds=1),
        sending_attempts=scheduled_runner.MAX_ATTEMPTS - 1,
    )
    shared_session.add(op)
    await shared_session.commit()

    _install_create_post_stub(
        monkeypatch, error=mm_module.MattermostError("create_post failed: HTTP 500")
    )
    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.FAILED
    assert op.cancellation_reason == CancellationReason.MM_FAILURE
    # Exhaustion shows a Dutch reason; the technical string stays in last_error.
    assert op.cancellation_detail == scheduled_runner._TRANSIENT_EXHAUSTED_DETAIL
    assert op.last_error == "create_post failed: HTTP 500"


# ---------- Abort-on-thread-change ----------------------------------------


async def test_abort_on_thread_change_new_reply_cancels(
    shared_session, user_id, monkeypatch
) -> None:
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, source_id="root-1", account_id=account.id)
    baseline = {
        "root_post_id": "root-1",
        "root_update_at_ms": 100,
        "reply_ids": ["r-a"],
        "reply_update_at_ms": [200],
    }
    op = await _seed_op(
        shared_session,
        card,
        abort_on_thread_change=True,
        thread_baseline=baseline,
    )
    await shared_session.commit()

    # Live thread now has 2 replies, baseline saw 1.
    _install_get_thread_stub(
        monkeypatch,
        {
            "order": ["root-1", "r-a", "r-b"],
            "posts": {
                "root-1": {"id": "root-1", "root_id": "", "update_at": 100},
                "r-a": {"id": "r-a", "root_id": "root-1", "update_at": 200},
                "r-b": {"id": "r-b", "root_id": "root-1", "update_at": 300},
            },
        },
    )
    _install_create_post_stub(monkeypatch)

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.CANCELLED
    assert op.cancellation_reason == CancellationReason.THREAD_CHANGED
    assert "reactie" in (op.cancellation_detail or "").lower()


async def test_abort_on_thread_change_is_ignored_for_a_channel_destined_row(
    shared_session, user_id, monkeypatch
) -> None:
    """The thread it watches is not where this row is going, so a change there
    must not cancel it. The same baseline cancels a thread-destined row."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, source_id="root-2", account_id=account.id)
    op = OutgoingPost(
        card_id=card.id,
        user_id=card.user_id,
        account_id=card.account_id,
        state=OutgoingState.SCHEDULED,
        destination=OutgoingDestination.CHANNEL,
        content="in het kanaal",
        scheduled_at=datetime.now(UTC) - timedelta(seconds=1),
        abort_on_thread_change=True,
        thread_baseline={
            "root_post_id": "root-2",
            "root_update_at_ms": 100,
            "reply_ids": ["r-a"],
            "reply_update_at_ms": [200],
        },
    )
    shared_session.add(op)
    await shared_session.commit()

    # Live thread gained a reply: this would cancel a thread-destined row.
    _install_get_thread_stub(
        monkeypatch,
        {
            "order": ["root-2", "r-a", "r-b"],
            "posts": {
                "root-2": {"id": "root-2", "root_id": "", "update_at": 100},
                "r-a": {"id": "r-a", "root_id": "root-2", "update_at": 200},
                "r-b": {"id": "r-b", "root_id": "root-2", "update_at": 300},
            },
        },
    )
    seen: dict = {}
    _install_create_post_stub(monkeypatch, post_id="p-chan-abort", seen=seen)

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.SENT
    assert op.sent_post_id == "p-chan-abort"
    assert seen["root_id"] is None


async def test_abort_on_thread_change_unchanged_sends(shared_session, user_id, monkeypatch) -> None:
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, source_id="root-1", account_id=account.id)
    baseline = {
        "root_post_id": "root-1",
        "root_update_at_ms": 100,
        "reply_ids": ["r-a"],
        "reply_update_at_ms": [200],
    }
    op = await _seed_op(
        shared_session,
        card,
        abort_on_thread_change=True,
        thread_baseline=baseline,
    )
    await shared_session.commit()

    _install_get_thread_stub(
        monkeypatch,
        {
            "order": ["root-1", "r-a"],
            "posts": {
                "root-1": {"id": "root-1", "root_id": "", "update_at": 100},
                "r-a": {"id": "r-a", "root_id": "root-1", "update_at": 200},
            },
        },
    )
    _install_create_post_stub(monkeypatch, post_id="ok")

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.SENT


async def test_abort_on_thread_change_root_edited_cancels(
    shared_session, user_id, monkeypatch
) -> None:
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, source_id="root-1", account_id=account.id)
    baseline = {
        "root_post_id": "root-1",
        "root_update_at_ms": 100,
        "reply_ids": [],
        "reply_update_at_ms": [],
    }
    op = await _seed_op(
        shared_session,
        card,
        abort_on_thread_change=True,
        thread_baseline=baseline,
    )
    await shared_session.commit()

    _install_get_thread_stub(
        monkeypatch,
        {
            "order": ["root-1"],
            "posts": {"root-1": {"id": "root-1", "root_id": "", "update_at": 200}},
        },
    )
    _install_create_post_stub(monkeypatch)

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.CANCELLED
    assert "hoofdbericht" in (op.cancellation_detail or "").lower()


# ---------- Files -----------------------------------------------------------


async def test_files_uploaded_then_attached_to_post(shared_session, user_id, monkeypatch) -> None:
    """Local file gets uploaded to MM at send-time, mm_file_id is attached."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)

    stored = outgoing_files.store_upload(
        user_id=user_id,
        filename="hello.txt",
        content=b"hello",
        mime="text/plain",
    )
    op = await _seed_op(
        shared_session,
        card,
        files=[
            {
                "ref": stored.ref,
                "name": stored.name,
                "mime": stored.mime,
                "size": stored.size,
            }
        ],
    )
    await shared_session.commit()

    captured: dict = {}

    async def fake_upload(self, *, channel_id, filename, content):
        captured["upload"] = {"channel_id": channel_id, "filename": filename, "size": len(content)}
        return MMFileUploaded(
            id="mm-file-1", name=filename, mime_type="text/plain", size=len(content)
        )

    async def fake_create(
        self, *, channel_id, message, root_id=None, file_ids=None, pending_post_id=None, marker=None
    ):
        captured["create"] = {"file_ids": list(file_ids or [])}
        return MMPost(
            id="post-x",
            channel_id=channel_id,
            user_id="u1",
            message=message,
            create_at_ms=1,
            root_id=root_id or "",
            update_at_ms=1,
        )

    monkeypatch.setattr(mm_module.MattermostClient, "upload_file", fake_upload)
    monkeypatch.setattr(mm_module.MattermostClient, "create_post", fake_create)

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.SENT
    # Sending an attachment leaves no audit row.
    assert (await shared_session.execute(select(AuditEvent))).scalars().all() == []
    assert captured["upload"]["filename"] == "hello.txt"
    assert captured["create"]["file_ids"] == ["mm-file-1"]


# ---------- Multi-per-card sequencing --------------------------------------


async def test_multi_per_card_sequence_order(shared_session, user_id, monkeypatch) -> None:
    """Two scheduled posts on the same card with identical scheduled_at fire
    in (sequence asc) order."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    same_time = datetime.now(UTC) - timedelta(seconds=1)
    await _seed_op(shared_session, card, content="first", sequence=0, scheduled_at=same_time)
    await _seed_op(shared_session, card, content="second", sequence=1, scheduled_at=same_time)
    await shared_session.commit()

    sent_messages: list[str] = []

    async def fake_create(
        self, *, channel_id, message, root_id=None, file_ids=None, pending_post_id=None, marker=None
    ):
        sent_messages.append(message)
        return MMPost(
            id=f"p-{len(sent_messages)}",
            channel_id=channel_id,
            user_id="u1",
            message=message,
            create_at_ms=1,
            root_id=root_id or "",
            update_at_ms=1,
        )

    monkeypatch.setattr(mm_module.MattermostClient, "create_post", fake_create)
    # Make the inter-send gap effectively zero so the test stays fast.
    monkeypatch.setattr(scheduled_runner, "PER_CARD_SEND_GAP_SECONDS", 0.0)

    await scheduled_runner.run_one_tick()

    assert sent_messages == ["first", "second"]


async def test_abort_on_thread_change_ignores_own_in_batch_replies(
    shared_session, user_id, monkeypatch
) -> None:
    """Two scheduled posts on the same card, both abort_on_thread_change=true,
    same baseline. The first send adds a reply to the live thread; the second
    must not be cancelled with thread_changed for that reason.
    """
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, source_id="root-1", account_id=account.id)

    baseline = {
        "root_post_id": "root-1",
        "root_update_at_ms": 100,
        "reply_ids": [],
        "reply_update_at_ms": [],
    }
    same_time = datetime.now(UTC) - timedelta(seconds=1)
    op1 = await _seed_op(
        shared_session,
        card,
        content="first",
        sequence=0,
        scheduled_at=same_time,
        abort_on_thread_change=True,
        thread_baseline=dict(baseline),
    )
    op2 = await _seed_op(
        shared_session,
        card,
        content="second",
        sequence=1,
        scheduled_at=same_time,
        abort_on_thread_change=True,
        thread_baseline=dict(baseline),
    )
    await shared_session.commit()

    # Thread state mutates as posts are created. fake_thread reflects the
    # currently-known live thread.
    posts_state: dict[str, dict] = {
        "root-1": {"id": "root-1", "root_id": "", "update_at": 100},
    }

    async def fake_thread(self, post_id):
        # Order: root first, then replies in insertion order.
        order = ["root-1"] + [pid for pid in posts_state if pid != "root-1"]
        return {"order": order, "posts": dict(posts_state)}

    sent_counter = {"n": 0}

    async def fake_create(
        self, *, channel_id, message, root_id=None, file_ids=None, pending_post_id=None, marker=None
    ):
        sent_counter["n"] += 1
        n = sent_counter["n"]
        post_id = f"p-{n}"
        update_at = 1000 + n
        posts_state[post_id] = {
            "id": post_id,
            "root_id": "root-1",
            "user_id": "u1",
            "props": {"waggle_post_id": marker},
            "update_at": update_at,
        }
        return MMPost(
            id=post_id,
            channel_id=channel_id,
            user_id="u1",
            message=message,
            create_at_ms=update_at,
            root_id=root_id or "",
            update_at_ms=update_at,
        )

    monkeypatch.setattr(mm_module.MattermostClient, "get_thread", fake_thread)
    monkeypatch.setattr(mm_module.MattermostClient, "create_post", fake_create)
    monkeypatch.setattr(scheduled_runner, "PER_CARD_SEND_GAP_SECONDS", 0.0)

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op1)
    await shared_session.refresh(op2)
    assert op1.state == OutgoingState.SENT, op1.cancellation_detail
    assert op2.state == OutgoingState.SENT, op2.cancellation_detail
    assert sent_counter["n"] == 2


async def test_a_card_less_reply_sends_into_the_stored_thread_root(
    shared_session, user_id, monkeypatch
) -> None:
    """A Postvak reply has no card to resolve a root from at fire time, so the
    root it was scheduled with rides on the row itself."""
    account = await _seed_account(shared_session, user_id)
    op = OutgoingPost(
        card_id=None,
        user_id=user_id,
        account_id=account.id,
        channel_id="chan-postvak",
        root_id="p-thread-root",
        state=OutgoingState.SCHEDULED,
        content="antwoord",
        scheduled_at=datetime.now(UTC) - timedelta(seconds=1),
    )
    shared_session.add(op)
    await shared_session.commit()

    seen: dict = {}
    _install_create_post_stub(monkeypatch, post_id="p-reply", seen=seen)

    async def fail_thread(self, post_id):
        raise AssertionError("a card-less row must not resolve a thread at send time")

    monkeypatch.setattr(mm_module.MattermostClient, "get_thread", fail_thread)

    await scheduled_runner.run_one_tick()

    assert seen["root_id"] == "p-thread-root"
    assert seen["channel_id"] == "chan-postvak"
    await shared_session.refresh(op)
    assert op.state == OutgoingState.SENT


async def test_a_card_less_row_without_a_root_still_posts_at_channel_level(
    shared_session, user_id, monkeypatch
) -> None:
    """The plain new-message row is unchanged by the reply column."""
    account = await _seed_account(shared_session, user_id)
    op = OutgoingPost(
        card_id=None,
        user_id=user_id,
        account_id=account.id,
        channel_id="chan-nieuw",
        state=OutgoingState.SCHEDULED,
        content="nieuw bericht",
        scheduled_at=datetime.now(UTC) - timedelta(seconds=1),
    )
    shared_session.add(op)
    await shared_session.commit()

    seen: dict = {}
    _install_create_post_stub(monkeypatch, post_id="p-new", seen=seen)

    await scheduled_runner.run_one_tick()

    assert seen["root_id"] is None
    await shared_session.refresh(op)
    assert op.state == OutgoingState.SENT


# ---------- Abort-on-thread-change without a card ---------------------------


async def _seed_cardless_reply(
    session,
    user_id: str,
    account,
    *,
    root_id: str | None = "root-pv",
    baseline=None,
    abort: bool = True,
    content: str = "antwoord",
) -> OutgoingPost:
    op = OutgoingPost(
        card_id=None,
        user_id=user_id,
        account_id=account.id,
        channel_id="chan-postvak",
        root_id=root_id,
        state=OutgoingState.SCHEDULED,
        content=content,
        scheduled_at=datetime.now(UTC) - timedelta(seconds=1),
        abort_on_thread_change=abort,
        thread_baseline=baseline,
    )
    session.add(op)
    await session.flush()
    return op


def _pv_baseline(**over) -> dict:
    baseline = {
        "root_post_id": "root-pv",
        "root_update_at_ms": 100,
        "reply_ids": ["r-a"],
        "reply_update_at_ms": [200],
    }
    baseline.update(over)
    return baseline


async def test_a_card_less_reply_is_cancelled_when_the_thread_gained_a_reply(
    shared_session, user_id, monkeypatch
) -> None:
    """The requirement in full: a Postvak reply whose conversation moved on is
    not sent. The root the row stores is the anchor a card would have been."""
    account = await _seed_account(shared_session, user_id)
    op = await _seed_cardless_reply(shared_session, user_id, account, baseline=_pv_baseline())
    await shared_session.commit()

    _install_get_thread_stub(
        monkeypatch,
        {
            "order": ["root-pv", "r-a", "r-b"],
            "posts": {
                "root-pv": {"id": "root-pv", "root_id": "", "update_at": 100},
                "r-a": {"id": "r-a", "root_id": "root-pv", "update_at": 200},
                "r-b": {"id": "r-b", "root_id": "root-pv", "update_at": 300},
            },
        },
    )
    seen: dict = {}
    _install_create_post_stub(monkeypatch, seen=seen)

    await scheduled_runner.run_one_tick()

    assert seen == {}, "the reply must not reach Mattermost"
    await shared_session.refresh(op)
    assert op.state == OutgoingState.CANCELLED
    assert op.cancellation_reason == CancellationReason.THREAD_CHANGED
    assert op.cancellation_detail == "1 nieuwe reactie sinds inplannen"


async def test_a_card_less_reply_is_cancelled_when_the_message_was_edited(
    shared_session, user_id, monkeypatch
) -> None:
    """The other half of what was asked for: the message itself changing. The
    baseline already carries the root's update_at, so an edit counts too."""
    account = await _seed_account(shared_session, user_id)
    op = await _seed_cardless_reply(shared_session, user_id, account, baseline=_pv_baseline())
    await shared_session.commit()

    _install_get_thread_stub(
        monkeypatch,
        {
            "order": ["root-pv", "r-a"],
            "posts": {
                "root-pv": {"id": "root-pv", "root_id": "", "update_at": 555},
                "r-a": {"id": "r-a", "root_id": "root-pv", "update_at": 200},
            },
        },
    )
    seen: dict = {}
    _install_create_post_stub(monkeypatch, seen=seen)

    await scheduled_runner.run_one_tick()

    assert seen == {}
    await shared_session.refresh(op)
    assert op.state == OutgoingState.CANCELLED
    assert op.cancellation_detail == "het hoofdbericht is gewijzigd"


async def test_a_card_less_reply_on_an_unchanged_thread_is_sent(
    shared_session, user_id, monkeypatch
) -> None:
    account = await _seed_account(shared_session, user_id)
    op = await _seed_cardless_reply(shared_session, user_id, account, baseline=_pv_baseline())
    await shared_session.commit()

    _install_get_thread_stub(
        monkeypatch,
        {
            "order": ["root-pv", "r-a"],
            "posts": {
                "root-pv": {"id": "root-pv", "root_id": "", "update_at": 100},
                "r-a": {"id": "r-a", "root_id": "root-pv", "update_at": 200},
            },
        },
    )
    seen: dict = {}
    _install_create_post_stub(monkeypatch, post_id="p-pv", seen=seen)

    await scheduled_runner.run_one_tick()

    assert seen["root_id"] == "root-pv"
    await shared_session.refresh(op)
    assert op.state == OutgoingState.SENT
    assert op.cancellation_reason is None


async def test_a_card_less_row_with_no_root_ignores_the_flag(
    shared_session, user_id, monkeypatch
) -> None:
    """A plain new message is not going into any thread, so a thread it once
    watched must not be able to cancel it - the mirror of destination=channel."""
    account = await _seed_account(shared_session, user_id)
    op = await _seed_cardless_reply(
        shared_session, user_id, account, root_id=None, baseline=_pv_baseline()
    )
    await shared_session.commit()

    async def fail_thread(self, post_id):
        raise AssertionError("a rootless row must not consult a thread")

    monkeypatch.setattr(mm_module.MattermostClient, "get_thread", fail_thread)
    _install_create_post_stub(monkeypatch, post_id="p-plain")

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.SENT


async def test_claim_skips_row_under_edit_hold(shared_session, user_id) -> None:
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    op = await _seed_op(shared_session, card)
    op.editing_until = datetime.now(UTC) + timedelta(seconds=60)
    await shared_session.commit()

    assert await scheduled_runner._claim_due_rows() == []
    await shared_session.refresh(op)
    assert op.state == OutgoingState.SCHEDULED


async def test_claim_takes_row_whose_edit_hold_expired(shared_session, user_id) -> None:
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    op = await _seed_op(shared_session, card)
    op.editing_until = datetime.now(UTC) - timedelta(seconds=5)
    await shared_session.commit()

    assert await scheduled_runner._claim_due_rows() == [op.id]
    await shared_session.refresh(op)
    assert op.state == OutgoingState.SENDING


async def test_try_claim_refuses_held_row(shared_session, user_id) -> None:
    from waggle.db import session_scope

    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    op = await _seed_op(shared_session, card)
    op.editing_until = datetime.now(UTC) + timedelta(seconds=60)
    await shared_session.commit()

    async with session_scope() as s:
        assert await scheduled_runner._try_claim(s, op.id) is False
    await shared_session.refresh(op)
    assert op.state == OutgoingState.SCHEDULED


# ---------- Direct and group messages ---------------------------------------

_DM_BASELINE = {"conversation": {"channel_id": "chan-postvak", "since_ms": 500}}


def _install_new_posts_stub(monkeypatch, result):
    async def fake_new(self, channel_id, since_ms):
        assert (channel_id, since_ms) == ("chan-postvak", 500)
        if isinstance(result, Exception):
            raise result
        return result

    monkeypatch.setattr(mm_module.MattermostClient, "list_new_posts", fake_new)


@pytest.mark.parametrize(
    ("posts", "detail"),
    [
        ([{"id": "n1", "user_id": "u2"}], "1 nieuw bericht sinds inplannen"),
        (
            [{"id": "n1", "user_id": "u2"}, {"id": "n2", "user_id": "u1"}],
            "2 nieuwe berichten sinds inplannen",
        ),
        # Scheduled through Waggle as well, but by the other side.
        (
            [{"id": "n1", "user_id": "u2", "props": {"waggle_post_id": "x"}}],
            "1 nieuw bericht sinds inplannen",
        ),
    ],
)
async def test_a_direct_message_is_held_when_something_was_said(
    shared_session, user_id, monkeypatch, posts, detail
) -> None:
    account = await _seed_account(shared_session, user_id)
    op = await _seed_cardless_reply(
        shared_session, user_id, account, root_id=None, baseline=_DM_BASELINE
    )
    await shared_session.commit()
    _install_new_posts_stub(monkeypatch, posts)
    seen: dict = {}
    _install_create_post_stub(monkeypatch, seen=seen)

    await scheduled_runner.run_one_tick()

    assert seen == {}
    await shared_session.refresh(op)
    assert op.state == OutgoingState.CANCELLED
    assert op.cancellation_reason == CancellationReason.THREAD_CHANGED
    assert op.cancellation_detail == detail


@pytest.mark.parametrize(
    "posts", [[], [{"id": "n1", "user_id": "u1", "props": {"waggle_post_id": "x"}}]]
)
async def test_a_direct_message_goes_out_when_only_our_own_queue_spoke(
    shared_session, user_id, monkeypatch, posts
) -> None:
    account = await _seed_account(shared_session, user_id)
    op = await _seed_cardless_reply(
        shared_session, user_id, account, root_id=None, baseline=_DM_BASELINE
    )
    await shared_session.commit()
    _install_new_posts_stub(monkeypatch, posts)
    _install_create_post_stub(monkeypatch)

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.SENT


async def test_an_unticked_direct_message_goes_out_regardless(
    shared_session, user_id, monkeypatch
) -> None:
    account = await _seed_account(shared_session, user_id)
    op = await _seed_cardless_reply(
        shared_session, user_id, account, root_id=None, baseline=_DM_BASELINE, abort=False
    )
    await shared_session.commit()
    _install_new_posts_stub(monkeypatch, AssertionError("must not look"))
    _install_create_post_stub(monkeypatch)

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.SENT


async def test_a_conversation_we_cannot_read_is_tried_again(
    shared_session, user_id, monkeypatch
) -> None:
    account = await _seed_account(shared_session, user_id)
    op = await _seed_cardless_reply(
        shared_session, user_id, account, root_id=None, baseline=_DM_BASELINE
    )
    await shared_session.commit()
    _install_new_posts_stub(monkeypatch, httpx.ConnectError("weg"))

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.SCHEDULED
    assert op.sending_attempts == 1


async def test_a_thread_reply_in_a_direct_message_watches_the_conversation_too(
    shared_session, user_id, monkeypatch
) -> None:
    """People answer a direct message outside the thread as well."""
    account = await _seed_account(shared_session, user_id)
    op = await _seed_cardless_reply(
        shared_session, user_id, account, baseline=_pv_baseline(**_DM_BASELINE)
    )
    await shared_session.commit()
    _install_get_thread_stub(
        monkeypatch,
        {
            "posts": {
                "root-pv": {"id": "root-pv", "update_at": 100},
                "r-a": {"id": "r-a", "root_id": "root-pv", "update_at": 200},
            }
        },
    )
    _install_new_posts_stub(monkeypatch, [{"id": "n1", "user_id": "u2"}])

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.cancellation_detail == "1 nieuw bericht sinds inplannen"


@pytest.mark.parametrize(
    ("root_edit", "reply_edit", "detail"),
    [
        (0, 0, None),
        (900, 0, "het hoofdbericht is gewijzigd"),
        (0, 900, "een eerdere reactie is bewerkt"),
    ],
)
async def test_only_an_edit_counts_as_a_changed_message(
    shared_session, user_id, monkeypatch, root_edit, reply_edit, detail
) -> None:
    """update_at moved on both posts, as it does for more than an edit."""
    account = await _seed_account(shared_session, user_id)
    op = await _seed_cardless_reply(
        shared_session,
        user_id,
        account,
        baseline=_pv_baseline(root_edit_at_ms=0, reply_edit_at_ms=[0]),
    )
    await shared_session.commit()
    _install_get_thread_stub(
        monkeypatch,
        {
            "posts": {
                "root-pv": {"id": "root-pv", "update_at": 900, "edit_at": root_edit},
                "r-a": {
                    "id": "r-a",
                    "root_id": "root-pv",
                    "update_at": 900,
                    "edit_at": reply_edit,
                },
            }
        },
    )
    _install_create_post_stub(monkeypatch)

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.cancellation_detail == detail
    assert op.state == (OutgoingState.CANCELLED if detail else OutgoingState.SENT)


@pytest.mark.parametrize("own_first", ["card", "postvak"])
async def test_our_own_queue_never_holds_a_reply_in_the_same_thread(
    shared_session, user_id, monkeypatch, own_first
) -> None:
    """One reply from a card, one from the Postvak: neither is news to the other."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, source_id="root-pv", account_id=account.id)
    baseline = _pv_baseline(root_edit_at_ms=0, reply_edit_at_ms=[0])
    from_card = await _seed_op(
        shared_session, card, abort_on_thread_change=True, thread_baseline=baseline
    )
    from_postvak = await _seed_cardless_reply(shared_session, user_id, account, baseline=baseline)
    first, second = (from_card, from_postvak) if own_first == "card" else (from_postvak, from_card)
    second.scheduled_at = datetime.now(UTC) + timedelta(hours=1)
    await shared_session.commit()
    posts = {
        "root-pv": {"id": "root-pv"},
        "r-a": {"id": "r-a", "root_id": "root-pv", "user_id": "u2"},
    }
    _install_get_thread_stub(monkeypatch, {"posts": posts})
    _install_create_post_stub(monkeypatch, post_id="p-mine")
    await scheduled_runner.run_one_tick()
    await shared_session.refresh(first)
    assert first.state == OutgoingState.SENT

    posts["p-mine"] = {
        "id": "p-mine",
        "root_id": "root-pv",
        "user_id": "u1",
        "props": {"waggle_post_id": str(first.id)},
    }
    await shared_session.refresh(second)
    second.scheduled_at = datetime.now(UTC) - timedelta(seconds=1)
    await shared_session.commit()
    await scheduled_runner.run_one_tick()

    await shared_session.refresh(second)
    assert second.state == OutgoingState.SENT, second.cancellation_detail


@pytest.mark.parametrize(
    "reply",
    [
        # Scheduled through Waggle as well, but by someone else.
        {"user_id": "u2", "props": {"waggle_post_id": "x"}},
        # Our own, but typed in Mattermost.
        {"user_id": "u1", "props": {}},
    ],
)
async def test_another_reply_in_the_thread_still_holds(
    shared_session, user_id, monkeypatch, reply
) -> None:
    account = await _seed_account(shared_session, user_id)
    op = await _seed_cardless_reply(shared_session, user_id, account, baseline=_pv_baseline())
    await shared_session.commit()
    _install_get_thread_stub(
        monkeypatch,
        {
            "posts": {
                "root-pv": {"id": "root-pv", "update_at": 100},
                "r-a": {"id": "r-a", "root_id": "root-pv", "update_at": 200},
                "r-b": {"id": "r-b", "root_id": "root-pv", **reply},
            }
        },
    )

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.cancellation_detail == "1 nieuwe reactie sinds inplannen"


@pytest.mark.parametrize(
    ("root_id", "code", "state", "detail"),
    [
        ("root-pv", 403, "failed", "Geen toegang tot dit kanaal (of je mag hier niet posten)."),
        ("root-pv", 404, "failed", "Het bericht waarop je antwoordt, bestaat niet meer."),
        (None, 404, "failed", "Dit kanaal bestaat niet meer."),
        ("root-pv", 503, "scheduled", None),
    ],
)
async def test_a_refused_check_fails_at_once_and_an_outage_is_retried(
    shared_session, user_id, monkeypatch, root_id, code, state, detail
) -> None:
    account = await _seed_account(shared_session, user_id)
    baseline = _pv_baseline() if root_id else _DM_BASELINE
    op = await _seed_cardless_reply(
        shared_session, user_id, account, root_id=root_id, baseline=baseline
    )
    await shared_session.commit()

    async def refuse(self, *args):
        request = httpx.Request("GET", "https://mm.example/api/v4/x")
        raise httpx.HTTPStatusError(
            "refused", request=request, response=httpx.Response(code, request=request)
        )

    monkeypatch.setattr(mm_module.MattermostClient, "get_thread", refuse)
    monkeypatch.setattr(mm_module.MattermostClient, "list_new_posts", refuse)

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert (op.state, op.cancellation_detail) == (state, detail)
