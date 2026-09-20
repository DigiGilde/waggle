"""Extended scheduled-runner tests targeting branches the main suite skips.

Covers:
- `_build_mm_client_for_row`: identity comes from the row, not the card;
  rejection paths (no account, account not ok, base_url missing/unsafe).
- `_group_rows_by_target`: keyed on (card_id, account_id) so one client per group is
  safe; skips a missing op id.
- `_mark_all_failed` (currently unused-helper but kept for symmetry).
- `_process_one` early returns: missing channel_id, op flipped out of
  state='sending' mid-tick.
- `_detect_thread_change` token-invalid + transient-error paths during the
  abort_on_thread_change check.
- `_upload_files_for_post` token-invalid + missing-file + MattermostError
  paths, plus already-uploaded reuse and ref-less entry skipping.
- `_resolve_thread_root_for_send` token-invalid + transient + card-gone
  branches, plus the cache-miss fetch+persist path.
- Generic exception during create_post.
- `_settle_sent` / `_settle_failed` / `_settle_cancelled` / `_settle_retry`
  / `_handle_token_invalid` early-returns when op vanishes mid-tick.
- `_mark_card_done_after_send` no-op branches (card gone, already done,
  reading_list already done).
- `_patch_peer_baselines_after_send` idempotency on re-send.
- `_detect_thread_change` no-baseline / replies-removed / reply-deleted /
  reply-edited returns.
- `recover_interrupted_sends` no-op branch on empty DB.
- `scheduled_loop` dry-run-disabled, recover-failure swallowing, generic
  tick-error swallowing, and cancellation handling.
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
from waggle.integrations.mattermost import MMFileUploaded, MMPost
from waggle.models import Base, Card, ConnectedAccount, OutgoingPost
from waggle.models.outgoing_post import CancellationReason, OutgoingDestination, OutgoingState
from waggle.services import outgoing_files, scheduled_runner


@pytest_asyncio.fixture
async def shared_session(tmp_path, monkeypatch):
    """Engine + session shared with the runner's session_scope() calls."""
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


# ---------- helpers ---------------------------------------------------------


async def _seed_account(
    session,
    user_id: str,
    *,
    base_url: str = "https://mm.example/api/v4",
    status: str = "ok",
    meta: dict | None = None,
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
        meta=meta,
    )
    session.add(account)
    await session.flush()
    return account


async def _seed_card(
    session,
    user_id: str,
    *,
    source_id: str = "p-card",
    thread_root_id=...,
    source_data: dict | None = None,
    account_id: str | None = None,
) -> Card:
    """Default thread_root_id == source_id so _resolve_thread_root_for_send
    short-circuits. Pass thread_root_id=None to force the fetch path.
    """
    if thread_root_id is ...:
        thread_root_id = source_id
    card = Card(
        user_id=user_id,
        account_id=account_id,
        source="mattermost",
        source_id=source_id,
        track="todo",
        position=100,
        thread_root_id=thread_root_id,
        source_data=source_data if source_data is not None else {"channel_id": "chan-1"},
    )
    session.add(card)
    await session.flush()
    return card


async def _seed_op(session, card, **kwargs) -> OutgoingPost:
    defaults = dict(
        card_id=card.id,
        user_id=card.user_id,
        account_id=card.account_id,
        state=OutgoingState.SCHEDULED,
        content="msg",
        scheduled_at=datetime.now(UTC) - timedelta(seconds=1),
        sequence=0,
        files=[],
    )
    defaults.update(kwargs)
    op = OutgoingPost(**defaults)
    session.add(op)
    await session.flush()
    return op


# ---------- _build_mm_client_for_row ---------------------------------------


async def test_build_mm_client_uses_the_rows_account_not_the_cards(
    shared_session,
    user_id,
) -> None:
    """The sender is the row's account, not the card's.

    A card carries the account it was synced from; a row carries the account it
    must be sent through. Those are the same today, but the runner must not depend
    on that - the card is not what we are sending, and from the new message
    on there may not be one.
    """
    card_account = await _seed_account(
        shared_session, user_id, base_url="https://card-server.example/api/v4"
    )
    row_account = await _seed_account(
        shared_session, user_id, base_url="https://row-server.example/api/v4"
    )
    card = await _seed_card(shared_session, user_id, account_id=card_account.id)
    op = await _seed_op(shared_session, card, account_id=row_account.id)
    await shared_session.commit()

    secret = os.environ["WAGGLE_SECRET_KEY"]
    client = await scheduled_runner._build_mm_client_for_row(op.id, secret)

    assert client is not None
    assert "row-server.example" in client.base_url


async def test_build_mm_client_returns_none_when_row_has_no_account(
    shared_session,
    user_id,
) -> None:
    """A row without an account has no route: it fails visibly instead of
    borrowing an identity from its card."""
    card_account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=card_account.id)
    op = await _seed_op(shared_session, card, account_id=None)
    await shared_session.commit()

    secret = os.environ["WAGGLE_SECRET_KEY"]
    client = await scheduled_runner._build_mm_client_for_row(op.id, secret)
    assert client is None


async def test_build_mm_client_returns_none_for_missing_row(shared_session) -> None:
    secret = os.environ["WAGGLE_SECRET_KEY"]
    client = await scheduled_runner._build_mm_client_for_row(uuid.uuid4(), secret)
    assert client is None


async def test_build_mm_client_returns_none_for_meta_without_base_url(
    shared_session,
    user_id,
) -> None:
    """Account has an empty base_url -> client is None.

    base_url is a first-class column (no longer inside meta); an empty value
    still routes through the same `if not base_url` rejection.
    """
    account = await _seed_account(shared_session, user_id, base_url="", meta={"user_id": "u1"})
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    op = await _seed_op(shared_session, card)
    await shared_session.commit()

    secret = os.environ["WAGGLE_SECRET_KEY"]
    client = await scheduled_runner._build_mm_client_for_row(op.id, secret)
    assert client is None


async def test_build_mm_client_raises_when_the_base_url_is_refused(
    shared_session,
    user_id,
    monkeypatch,
) -> None:
    """A refused base_url is not "no account": the SSRF guard also refuses a
    hostname that does not resolve, which is a DNS blip and not a verdict on
    the stored URL. It raises so the caller can retry."""
    from waggle.services import scheduled_runner as sr

    def _raise(_url):
        raise ValueError("unsafe")

    monkeypatch.setattr(sr, "validate_base_url_safe", _raise)

    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    op = await _seed_op(shared_session, card)
    await shared_session.commit()

    secret = os.environ["WAGGLE_SECRET_KEY"]
    with pytest.raises(sr._ClientUnavailableError):
        await sr._build_mm_client_for_row(op.id, secret)


async def test_build_mm_client_raises_when_the_token_cannot_be_decrypted(
    shared_session,
    user_id,
) -> None:
    """An unreadable token can be a key rotation mid-flight. Before, the raw
    fernet error escaped into asyncio.gather and left the row in 'sending'
    until a restart failed it."""
    from waggle.services import scheduled_runner as sr

    account = await _seed_account(shared_session, user_id)
    account.token_encrypted = b"not-a-fernet-token"
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    op = await _seed_op(shared_session, card)
    await shared_session.commit()

    secret = os.environ["WAGGLE_SECRET_KEY"]
    with pytest.raises(sr._ClientUnavailableError):
        await sr._build_mm_client_for_row(op.id, secret)


async def test_build_mm_client_returns_none_when_account_status_not_ok(
    shared_session,
    user_id,
) -> None:
    account = await _seed_account(shared_session, user_id, status="expired")
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    op = await _seed_op(shared_session, card)
    await shared_session.commit()

    secret = os.environ["WAGGLE_SECRET_KEY"]
    client = await scheduled_runner._build_mm_client_for_row(op.id, secret)
    assert client is None


async def test_build_mm_client_returns_dev_mock_when_installed(
    shared_session,
    user_id,
    monkeypatch,
) -> None:
    """With the dev mock installed, a runner row resolves to it so scheduled
    sends work in the preview without a real Mattermost."""
    from devtools.mattermost_dev import DevMockMattermostClient
    from devtools.mattermost_dev import install as install_mm_mock
    from waggle.services import scheduled_runner as sr

    install_mm_mock()

    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    op = await _seed_op(shared_session, card)
    await shared_session.commit()

    secret = os.environ["WAGGLE_SECRET_KEY"]
    client = await sr._build_mm_client_for_row(op.id, secret)
    assert isinstance(client, DevMockMattermostClient)


async def test_a_refused_base_url_reschedules_the_row_instead_of_failing_it(
    shared_session,
    user_id,
    monkeypatch,
) -> None:
    """The whole point: tomorrow's post survives a DNS hiccup at tick time.

    Nothing reached Mattermost, so a retry cannot double-post - unlike the
    ambiguous transport errors, which stay terminal on purpose.
    """
    from waggle.services import scheduled_runner as sr

    def _raise(_url):
        raise ValueError("does not resolve")

    monkeypatch.setattr(sr, "validate_base_url_safe", _raise)

    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    op = await _seed_op(shared_session, card)
    await shared_session.commit()

    await sr.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.SCHEDULED
    assert op.sending_attempts == 1
    assert op.scheduled_at > datetime.now(UTC)
    assert op.cancellation_detail is None


async def test_an_unreadable_token_that_runs_out_of_retries_says_so(
    shared_session,
    user_id,
) -> None:
    """The exhaustion reason has to name the cause the raise site knew about.

    "Mattermost was tijdelijk niet bereikbaar" would send the user to look at
    Mattermost, while the server was reachable and the koppeling is what needs
    redoing. Seeded one attempt short so a single tick exhausts it.
    """
    account = await _seed_account(shared_session, user_id)
    account.token_encrypted = b"not-a-fernet-token"
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    op = await _seed_op(shared_session, card, sending_attempts=scheduled_runner.MAX_ATTEMPTS - 1)
    await shared_session.commit()

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.FAILED
    assert op.cancellation_detail == scheduled_runner._ACCOUNT_UNREADABLE_DETAIL


async def test_an_unreachable_server_that_runs_out_of_retries_blames_the_connection(
    shared_session,
    user_id,
    monkeypatch,
) -> None:
    """The other raise site keeps the default: here the connection really is
    what failed, so the two reasons must not collapse into one."""
    from waggle.services import scheduled_runner as sr

    def _raise(_url):
        raise ValueError("does not resolve")

    monkeypatch.setattr(sr, "validate_base_url_safe", _raise)

    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    op = await _seed_op(shared_session, card, sending_attempts=sr.MAX_ATTEMPTS - 1)
    await shared_session.commit()

    await sr.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.FAILED
    assert op.cancellation_detail == sr._TRANSIENT_EXHAUSTED_DETAIL


async def test_a_row_without_an_account_still_fails_terminally(
    shared_session,
    user_id,
) -> None:
    """The other branch stays as it was: no account_id is a property of the row,
    not of the network, so retrying it would only delay the same outcome."""
    card_account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=card_account.id)
    op = await _seed_op(shared_session, card, account_id=None)
    await shared_session.commit()

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.FAILED
    assert op.cancellation_detail == "geen Mattermost-account gekoppeld"
    assert op.cancellation_reason == CancellationReason.TOKEN_EXPIRED


# ---------- _group_rows_by_target ------------------------------------------


async def test_group_rows_skips_missing_id(shared_session, user_id) -> None:
    """An id passed in but no row in the DB -> the loop body continues."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    op = await _seed_op(shared_session, card)
    await shared_session.commit()

    out = await scheduled_runner._group_rows_by_target([op.id, uuid.uuid4()])
    # Key: (user_id, card_id, account_id, channel_id); a card row has channel_id None.
    assert list(out.keys()) == [(user_id, card.id, account.id, None)]
    assert out[(user_id, card.id, account.id, None)] == [op.id]


async def test_group_rows_separates_rows_with_different_accounts(shared_session, user_id) -> None:
    """One client is built per group and reused for every row in it, so a group must be
    single-account. Grouping on the card alone would put these two in one bucket and
    send both with whichever account happened to come first."""
    account_a = await _seed_account(shared_session, user_id, base_url="https://a.example/api/v4")
    account_b = await _seed_account(shared_session, user_id, base_url="https://b.example/api/v4")
    card = await _seed_card(shared_session, user_id, account_id=account_a.id)
    op_a = await _seed_op(shared_session, card, account_id=account_a.id)
    op_b = await _seed_op(shared_session, card, account_id=account_b.id)
    await shared_session.commit()

    out = await scheduled_runner._group_rows_by_target([op_a.id, op_b.id])

    assert out == {
        (user_id, card.id, account_a.id, None): [op_a.id],
        (user_id, card.id, account_b.id, None): [op_b.id],
    }


# ---------- _mark_all_failed (currently unused helper) ---------------------


async def test_mark_all_failed_only_flips_sending_rows(shared_session, user_id) -> None:
    """Cover lines 187-197: helper is unused in production but reachable."""
    card = await _seed_card(shared_session, user_id)
    op_sending = await _seed_op(shared_session, card, state=OutgoingState.SENDING, content="a")
    op_scheduled = await _seed_op(shared_session, card, state=OutgoingState.SCHEDULED, content="b")
    await shared_session.commit()

    await scheduled_runner._mark_all_failed(
        [op_sending.id, op_scheduled.id, uuid.uuid4()],
        CancellationReason.MM_FAILURE,
        "detail-x",
    )

    await shared_session.refresh(op_sending)
    await shared_session.refresh(op_scheduled)
    assert op_sending.state == OutgoingState.FAILED
    assert op_sending.cancellation_reason == CancellationReason.MM_FAILURE
    assert op_sending.cancellation_detail == "detail-x"
    # Non-sending row left alone.
    assert op_scheduled.state == OutgoingState.SCHEDULED


# ---------- _process_one early-returns ------------------------------------


@pytest.mark.parametrize("destination", [OutgoingDestination.THREAD, OutgoingDestination.CHANNEL])
async def test_process_one_no_channel_id_marks_failed(
    shared_session,
    user_id,
    monkeypatch,
    destination,
) -> None:
    """source_data missing channel_id -> _settle_failed via CancellationReason.MM_FAILURE
    (lines 219-220), for both a thread- and a channel-destined row."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, source_data={}, account_id=account.id)
    op = await _seed_op(shared_session, card, destination=destination)
    await shared_session.commit()

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.FAILED
    assert op.cancellation_reason == CancellationReason.MM_FAILURE
    assert op.cancellation_detail == "kaart mist kanaal-id"


async def test_process_one_returns_when_op_not_in_sending(
    shared_session,
    user_id,
    monkeypatch,
) -> None:
    """Cover line 210: op.state has been changed away from 'sending' mid-tick.

    We invoke _process_one directly with a row that's still in 'scheduled'
    so the early-return triggers without going through _claim_due_rows.
    """
    await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id)
    op = await _seed_op(shared_session, card, state=OutgoingState.SCHEDULED)
    await shared_session.commit()

    class _DummyClient:  # type: ignore[no-untyped-def]
        pass

    # Should be a no-op since op.state != OutgoingState.SENDING.
    await scheduled_runner._process_one(_DummyClient(), card.id, op.id)

    await shared_session.refresh(op)
    assert op.state == OutgoingState.SCHEDULED


async def test_process_one_returns_when_card_missing(
    shared_session,
    user_id,
    monkeypatch,
) -> None:
    """Cover line 210: card is None mid-tick (deleted between phase 1 and 2)."""
    await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id)
    op = await _seed_op(shared_session, card, state=OutgoingState.SENDING)
    await shared_session.commit()
    cid = card.id
    op_id = op.id

    # Delete the card directly via SQL.
    from sqlalchemy import delete

    await shared_session.execute(delete(OutgoingPost).where(OutgoingPost.id == op_id))
    await shared_session.execute(delete(Card).where(Card.id == cid))
    await shared_session.commit()

    class _DummyClient:
        pass

    # No row exists; should silently return.
    await scheduled_runner._process_one(_DummyClient(), cid, op_id)


# ---------- _detect_thread_change failure paths ----------------------------


async def test_abort_check_token_invalid_marks_failed(
    shared_session,
    user_id,
    monkeypatch,
) -> None:
    """get_thread() raises MattermostTokenInvalidError during abort check
    -> _handle_token_invalid path (lines 226-228)."""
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

    async def boom(self, post_id):
        raise mm_module.MattermostTokenInvalidError("nope")

    monkeypatch.setattr(mm_module.MattermostClient, "get_thread", boom)

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.FAILED
    assert op.cancellation_reason == CancellationReason.TOKEN_EXPIRED


async def test_abort_check_generic_error_retries(
    shared_session,
    user_id,
    monkeypatch,
) -> None:
    """Non-MM exception during abort check -> _settle_retry (lines 229-232)."""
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

    async def kaboom(self, post_id):
        raise RuntimeError("network blip")

    monkeypatch.setattr(mm_module.MattermostClient, "get_thread", kaboom)

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.SCHEDULED
    assert op.sending_attempts == 1


# ---------- file upload failure paths --------------------------------------


async def test_file_upload_token_invalid(shared_session, user_id, monkeypatch) -> None:
    """upload_file raises MattermostTokenInvalidError -> lines 240-242."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    stored = outgoing_files.store_upload(
        user_id=user_id, filename="a.txt", content=b"a", mime="text/plain"
    )
    op = await _seed_op(
        shared_session,
        card,
        files=[{"ref": stored.ref, "name": stored.name, "mime": stored.mime, "size": stored.size}],
    )
    await shared_session.commit()

    async def fake_upload(self, *, channel_id, filename, content):
        raise mm_module.MattermostTokenInvalidError("expired")

    monkeypatch.setattr(mm_module.MattermostClient, "upload_file", fake_upload)

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.FAILED
    assert op.cancellation_reason == CancellationReason.TOKEN_EXPIRED


async def test_file_upload_missing_on_disk(shared_session, user_id, monkeypatch) -> None:
    """outgoing_files.read_file_bytes raises FileNotFoundLocalError ->
    FileMissingOnDiskError -> _settle_failed (lines 243-245, 503-504)."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    op = await _seed_op(
        shared_session,
        card,
        files=[{"ref": "no-such-ref", "name": "a.txt", "mime": "text/plain", "size": 1}],
    )
    await shared_session.commit()

    async def never_called(self, *, channel_id, filename, content):
        raise AssertionError("upload should not be reached")

    monkeypatch.setattr(mm_module.MattermostClient, "upload_file", never_called)

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.FAILED
    assert op.cancellation_reason == CancellationReason.MM_FAILURE
    assert "lokaal bestand" in (op.cancellation_detail or "")


async def test_file_upload_mm_error_retries(shared_session, user_id, monkeypatch) -> None:
    """upload_file raises MattermostError -> _settle_retry (lines 246-248)."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    stored = outgoing_files.store_upload(
        user_id=user_id, filename="b.txt", content=b"b", mime="text/plain"
    )
    op = await _seed_op(
        shared_session,
        card,
        files=[{"ref": stored.ref, "name": stored.name, "mime": stored.mime, "size": stored.size}],
    )
    await shared_session.commit()

    async def fake_upload(self, *, channel_id, filename, content):
        raise mm_module.MattermostError("upload failed: HTTP 500")

    monkeypatch.setattr(mm_module.MattermostClient, "upload_file", fake_upload)

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.SCHEDULED
    assert op.sending_attempts == 1


async def test_file_upload_reuses_existing_mm_file_id(
    shared_session,
    user_id,
    monkeypatch,
) -> None:
    """File entry already has mm_file_id from a prior attempt - reuse, do
    not re-upload (lines 494-497)."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    op = await _seed_op(
        shared_session,
        card,
        files=[
            {
                "ref": "ignored",
                "name": "x.txt",
                "mime": "text/plain",
                "size": 1,
                "mm_file_id": "already-uploaded",
            }
        ],
    )
    await shared_session.commit()

    async def never_called(self, *, channel_id, filename, content):
        raise AssertionError("upload_file should not be called when mm_file_id is set")

    monkeypatch.setattr(mm_module.MattermostClient, "upload_file", never_called)

    captured: dict = {}

    async def fake_create(
        self, *, channel_id, message, root_id=None, file_ids=None, pending_post_id=None
    ):
        captured["file_ids"] = list(file_ids or [])
        return MMPost(
            id="p",
            channel_id=channel_id,
            user_id="u1",
            message=message,
            create_at_ms=1,
            root_id=root_id or "",
            update_at_ms=1,
        )

    # Stub thread fetch too in case the card has no cached thread_root_id.
    async def fake_thread(self, post_id):
        return {
            "order": [post_id],
            "posts": {post_id: {"id": post_id, "root_id": "", "update_at": 1}},
        }

    monkeypatch.setattr(mm_module.MattermostClient, "create_post", fake_create)
    monkeypatch.setattr(mm_module.MattermostClient, "get_thread", fake_thread)

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.SENT, (op.last_error, op.cancellation_detail)
    assert captured["file_ids"] == ["already-uploaded"]


async def test_file_upload_not_repeated_after_post_retry(
    shared_session, user_id, monkeypatch
) -> None:
    """Upload succeeds but create_post fails -> retry. The mm_file_id memo is
    persisted onto the row, so the retry reuses it instead of re-uploading a
    duplicate attachment (S1)."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    stored = outgoing_files.store_upload(
        user_id=user_id, filename="c.txt", content=b"cc", mime="text/plain"
    )
    op = await _seed_op(
        shared_session,
        card,
        files=[{"ref": stored.ref, "name": stored.name, "mime": stored.mime, "size": stored.size}],
    )
    await shared_session.commit()

    uploads = {"n": 0}

    async def counting_upload(self, *, channel_id, filename, content):
        uploads["n"] += 1
        return MMFileUploaded(id="mm-c-1", name=filename, mime_type="text/plain", size=len(content))

    async def fake_thread(self, post_id):
        return {
            "order": [post_id],
            "posts": {post_id: {"id": post_id, "root_id": "", "update_at": 1}},
        }

    async def create_fails(
        self, *, channel_id, message, root_id=None, file_ids=None, pending_post_id=None
    ):
        raise mm_module.MattermostError("create failed: HTTP 500")

    monkeypatch.setattr(mm_module.MattermostClient, "upload_file", counting_upload)
    monkeypatch.setattr(mm_module.MattermostClient, "get_thread", fake_thread)
    monkeypatch.setattr(mm_module.MattermostClient, "create_post", create_fails)

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.SCHEDULED
    assert uploads["n"] == 1
    assert op.files[0]["mm_file_id"] == "mm-c-1"  # memo persisted for the retry

    # Make it due again and let create_post succeed; upload must not run twice.
    op.scheduled_at = datetime.now(UTC) - timedelta(seconds=1)
    await shared_session.commit()

    captured: dict = {}

    async def create_ok(
        self, *, channel_id, message, root_id=None, file_ids=None, pending_post_id=None
    ):
        captured["file_ids"] = list(file_ids or [])
        return MMPost(
            id="p",
            channel_id=channel_id,
            user_id="u1",
            message=message,
            create_at_ms=1,
            root_id=root_id or "",
            update_at_ms=1,
        )

    monkeypatch.setattr(mm_module.MattermostClient, "create_post", create_ok)

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.SENT, (op.last_error, op.cancellation_detail)
    assert uploads["n"] == 1  # no re-upload on the retry
    assert captured["file_ids"] == ["mm-c-1"]


async def test_persist_files_memo_noop_when_op_missing(shared_session) -> None:
    """_persist_files_memo silently returns if the row vanished mid-tick."""
    await scheduled_runner._persist_files_memo(uuid.uuid4(), [{"ref": "r", "mm_file_id": "x"}])


async def test_delete_account_returns_parked_refs_to_purge(shared_session, user_id) -> None:
    """Unlinking an account returns its outgoing-posts' parked refs to purge (P2)."""
    from waggle.services import account_service

    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    stored = outgoing_files.store_upload(
        user_id=user_id, filename="d.txt", content=b"d", mime="text/plain"
    )
    await _seed_op(
        shared_session,
        card,
        sequence=0,
        files=[{"ref": stored.ref, "name": stored.name, "mime": stored.mime, "size": stored.size}],
    )
    # A second row with a ref-less dict and a non-dict entry: neither yields a ref.
    await _seed_op(shared_session, card, sequence=1, files=[{"name": "no-ref"}, "not-a-dict"])
    await shared_session.commit()

    deleted, refs = await account_service.delete_account_by_id(shared_session, user_id, account.id)
    assert deleted is True
    assert refs == [stored.ref]


async def test_file_upload_skips_entry_without_ref(shared_session, user_id, monkeypatch) -> None:
    """A file entry without `ref` and without `mm_file_id` is skipped silently
    (line 500). The post still goes out with no file_ids."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    op = await _seed_op(
        shared_session,
        card,
        files=[{"name": "no-ref.txt", "mime": "text/plain", "size": 1}],
    )
    await shared_session.commit()

    captured: dict = {}

    async def fake_create(
        self, *, channel_id, message, root_id=None, file_ids=None, pending_post_id=None
    ):
        captured["file_ids"] = list(file_ids or [])
        return MMPost(
            id="p",
            channel_id=channel_id,
            user_id="u1",
            message=message,
            create_at_ms=1,
            root_id=root_id or "",
            update_at_ms=1,
        )

    monkeypatch.setattr(mm_module.MattermostClient, "create_post", fake_create)

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.SENT
    assert captured["file_ids"] == []


# ---------- _resolve_thread_root_for_send ----------------------------------


async def test_resolve_thread_root_token_invalid(shared_session, user_id, monkeypatch) -> None:
    """No cached thread_root_id, get_thread raises token-invalid -> _handle_token_invalid
    (lines 253-255)."""
    account = await _seed_account(shared_session, user_id)
    # No thread_root_id cached -> runner must fetch.
    card = await _seed_card(shared_session, user_id, thread_root_id=None, account_id=account.id)
    op = await _seed_op(shared_session, card)
    await shared_session.commit()

    async def boom(self, post_id):
        raise mm_module.MattermostTokenInvalidError("nope")

    monkeypatch.setattr(mm_module.MattermostClient, "get_thread", boom)

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.FAILED
    assert op.cancellation_reason == CancellationReason.TOKEN_EXPIRED


async def test_resolve_thread_root_generic_error_retries(
    shared_session,
    user_id,
    monkeypatch,
) -> None:
    """get_thread raises a non-MM error -> _settle_retry (lines 256-258)."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, thread_root_id=None, account_id=account.id)
    op = await _seed_op(shared_session, card)
    await shared_session.commit()

    async def kaboom(self, post_id):
        raise RuntimeError("dns blip")

    monkeypatch.setattr(mm_module.MattermostClient, "get_thread", kaboom)

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.SCHEDULED
    assert op.sending_attempts == 1


async def test_resolve_thread_root_fetch_and_persist(
    shared_session,
    user_id,
    monkeypatch,
) -> None:
    """thread_root_id is None -> fetch + persist on the card (lines 525-544)."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(
        shared_session,
        user_id,
        thread_root_id=None,
        source_id="orig-source-id",
        account_id=account.id,
    )
    op = await _seed_op(shared_session, card)
    await shared_session.commit()

    async def fake_thread(self, post_id):
        # Order with one root + one reply; root has no root_id.
        return {
            "order": ["root-x", "reply-y"],
            "posts": {
                "root-x": {"id": "root-x", "root_id": "", "update_at": 1},
                "reply-y": {"id": "reply-y", "root_id": "root-x", "update_at": 2},
            },
        }

    monkeypatch.setattr(mm_module.MattermostClient, "get_thread", fake_thread)

    captured: dict = {}

    async def fake_create(
        self, *, channel_id, message, root_id=None, file_ids=None, pending_post_id=None
    ):
        captured["root_id"] = root_id
        return MMPost(
            id="p",
            channel_id=channel_id,
            user_id="u1",
            message=message,
            create_at_ms=1,
            root_id=root_id or "",
            update_at_ms=1,
        )

    monkeypatch.setattr(mm_module.MattermostClient, "create_post", fake_create)

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    await shared_session.refresh(card)
    assert op.state == OutgoingState.SENT
    assert captured["root_id"] == "root-x"
    assert card.thread_root_id == "root-x"


async def test_resolve_thread_root_falls_back_to_source_id_when_no_root_in_order(
    shared_session,
    user_id,
    monkeypatch,
) -> None:
    """All posts in `order` have a root_id -> fallback to source_id (line 537)."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(
        shared_session,
        user_id,
        thread_root_id=None,
        source_id="my-source-id",
        account_id=account.id,
    )
    op = await _seed_op(shared_session, card)
    await shared_session.commit()

    async def fake_thread(self, post_id):
        return {
            "order": ["only-reply"],
            "posts": {
                "only-reply": {"id": "only-reply", "root_id": "phantom", "update_at": 5},
            },
        }

    monkeypatch.setattr(mm_module.MattermostClient, "get_thread", fake_thread)

    captured: dict = {}

    async def fake_create(
        self, *, channel_id, message, root_id=None, file_ids=None, pending_post_id=None
    ):
        captured["root_id"] = root_id
        return MMPost(
            id="p",
            channel_id=channel_id,
            user_id="u1",
            message=message,
            create_at_ms=1,
            root_id=root_id or "",
            update_at_ms=1,
        )

    monkeypatch.setattr(mm_module.MattermostClient, "create_post", fake_create)

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.SENT
    assert captured["root_id"] == "my-source-id"


async def test_resolve_thread_root_card_disappeared(
    shared_session,
    user_id,
    monkeypatch,
) -> None:
    """Cover line 522: card is None inside _resolve_thread_root_for_send."""

    class _Client:
        pass

    with pytest.raises(scheduled_runner.FileMissingOnDiskError):
        await scheduled_runner._resolve_thread_root_for_send(_Client(), uuid.uuid4())


async def test_resolve_thread_root_card_deleted_between_fetch_and_persist(
    shared_session,
    user_id,
    monkeypatch,
) -> None:
    """Branch 541->544: card disappears between the get_thread call and the
    re-open of session_scope() to persist the resolved root.
    """
    from sqlalchemy import delete

    card = await _seed_card(shared_session, user_id, source_id="orig", thread_root_id=None)
    await shared_session.commit()
    cid = card.id

    async def fake_thread(self, post_id):
        # Delete the card mid-tick.
        from waggle.db import session_scope as ss

        async with ss() as s:
            await s.execute(delete(Card).where(Card.id == cid))
        return {
            "order": ["root-x"],
            "posts": {"root-x": {"id": "root-x", "root_id": "", "update_at": 1}},
        }

    class _Client:
        async def get_thread(self, post_id):
            return await fake_thread(self, post_id)

    out = await scheduled_runner._resolve_thread_root_for_send(_Client(), cid)
    assert out == "root-x"  # Function still returns root_id even though card was deleted.


# ---------- create_post generic exception ----------------------------------


async def test_create_post_generic_exception_retries(
    shared_session,
    user_id,
    monkeypatch,
) -> None:
    """create_post raises a non-MM, non-token exception (lines 274-276)."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    op = await _seed_op(shared_session, card)
    await shared_session.commit()

    async def kaboom(
        self, *, channel_id, message, root_id=None, file_ids=None, pending_post_id=None
    ):
        raise RuntimeError("connection reset")

    monkeypatch.setattr(mm_module.MattermostClient, "create_post", kaboom)

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.SCHEDULED
    assert op.sending_attempts == 1
    assert "connection reset" in (op.last_error or "") or op.last_error  # sanitized


# ---------- _settle_* op-missing branches ----------------------------------


async def test_settle_sent_returns_when_op_missing(shared_session, user_id) -> None:
    """Cover line 304."""
    await scheduled_runner._settle_sent(uuid.uuid4(), "p", 1, [], user_id)


async def test_settle_cancelled_returns_when_op_missing(shared_session) -> None:
    """Cover line 420."""
    await scheduled_runner._settle_cancelled(uuid.uuid4(), "r", "d")


async def test_settle_failed_returns_when_op_missing(shared_session) -> None:
    """Cover line 431."""
    await scheduled_runner._settle_failed(uuid.uuid4(), "d", "r")


async def test_settle_retry_returns_when_op_missing(shared_session) -> None:
    """Cover line 444."""
    await scheduled_runner._settle_retry(uuid.uuid4(), "err")


async def test_settle_sent_skips_files_without_ref(
    shared_session,
    user_id,
    monkeypatch,
) -> None:
    """Cover the falsy-ref branch in the post-success file-cleanup loop
    (322->320 i.e. continue the loop without delete_ref)."""
    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    op = await _seed_op(
        shared_session,
        card,
        files=[
            {"name": "no-ref.txt", "mime": "text/plain", "size": 1},  # no ref -> skip delete
        ],
    )
    await shared_session.commit()

    async def fake_create(
        self, *, channel_id, message, root_id=None, file_ids=None, pending_post_id=None
    ):
        return MMPost(
            id="p",
            channel_id=channel_id,
            user_id="u1",
            message=message,
            create_at_ms=1,
            root_id=root_id or "",
            update_at_ms=1,
        )

    deleted: list[str] = []
    real_delete = outgoing_files.delete_ref

    def tracking_delete(ref, owner):
        deleted.append(ref)
        return real_delete(ref, owner)

    monkeypatch.setattr(mm_module.MattermostClient, "create_post", fake_create)
    monkeypatch.setattr(outgoing_files, "delete_ref", tracking_delete)

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.SENT
    assert deleted == []


# ---------- _patch_peer_baselines_after_send idempotency -------------------


async def test_patch_peer_baselines_idempotent_when_post_id_already_present(
    shared_session,
    user_id,
    monkeypatch,
) -> None:
    """Cover line 366: peer baseline already contains the sent post id."""
    from waggle.db import session_scope

    card = await _seed_card(shared_session, user_id, source_id="root-1")
    peer = await _seed_op(
        shared_session,
        card,
        state=OutgoingState.SCHEDULED,
        content="peer",
        abort_on_thread_change=True,
        thread_baseline={
            "root_post_id": "root-1",
            "root_update_at_ms": 100,
            "reply_ids": ["already-there"],
            "reply_update_at_ms": [42],
        },
    )
    sender = await _seed_op(shared_session, card, state=OutgoingState.SENDING, content="sender")
    await shared_session.commit()

    async with session_scope() as s:
        await scheduled_runner._patch_peer_baselines_after_send(
            s,
            user_id=user_id,
            card_id=card.id,
            root_id="root-1",
            sent_op_id=sender.id,
            sent_post_id="already-there",
            sent_update_at_ms=999,
        )
        await s.commit()

    await shared_session.refresh(peer)
    # Baseline unchanged because already-there was already in reply_ids.
    assert peer.thread_baseline["reply_ids"] == ["already-there"]
    assert peer.thread_baseline["reply_update_at_ms"] == [42]


# ---------- _mark_card_done_after_send no-op branches ----------------------


async def test_mark_card_done_returns_when_card_missing(shared_session) -> None:
    """Cover line 393."""
    await scheduled_runner._mark_card_done_after_send(uuid.uuid4())


async def test_mark_card_done_reading_list_already_completed(shared_session, user_id) -> None:
    """Cover line 396: reading_list card already has completed_at."""
    from waggle.models.base import utcnow

    card = await _seed_card(shared_session, user_id)
    card.track = "reading_list"
    already = utcnow()
    card.completed_at = already
    await shared_session.commit()

    await scheduled_runner._mark_card_done_after_send(card.id)

    await shared_session.refresh(card)
    # Idempotent: completed_at unchanged.
    assert card.completed_at == already


async def test_mark_card_done_todo_already_completed(shared_session, user_id) -> None:
    """Cover line 402: todo card already completed - early-return, no
    cleanup-status mutation."""
    from waggle.models.base import utcnow

    card = await _seed_card(shared_session, user_id)
    already = utcnow()
    card.completed_at = already
    card.cleanup_status = "succeeded"
    await shared_session.commit()

    await scheduled_runner._mark_card_done_after_send(card.id)

    await shared_session.refresh(card)
    assert card.completed_at == already
    assert card.cleanup_status == "succeeded"


# ---------- _handle_token_invalid branches ---------------------------------


async def test_handle_token_invalid_skips_op_not_in_sending(shared_session, user_id) -> None:
    """Cover line 468: op state already not 'sending'."""
    card = await _seed_card(shared_session, user_id)
    op = await _seed_op(shared_session, card, state=OutgoingState.SCHEDULED)
    await shared_session.commit()

    await scheduled_runner._handle_token_invalid([op.id, uuid.uuid4()])

    await shared_session.refresh(op)
    # Untouched because op.state != OutgoingState.SENDING.
    assert op.state == OutgoingState.SCHEDULED


# ---------- _detect_thread_change extra branches ---------------------------


async def test_detect_thread_change_no_baseline_root_returns_none(
    shared_session,
    user_id,
    monkeypatch,
) -> None:
    """Cover line 555: baseline.root_post_id missing -> returns None (no abort)."""

    class _Client:
        async def get_thread(self, post_id):  # pragma: no cover - never reached
            raise AssertionError("get_thread should not be called")

    out = await scheduled_runner._detect_thread_change(_Client(), {})
    assert out is None


async def test_detect_thread_change_replies_removed(
    shared_session,
    user_id,
    monkeypatch,
) -> None:
    """Cover line 573: live thread has fewer replies than baseline."""

    class _Client:
        async def get_thread(self, post_id):
            # Baseline has 2 replies but the live thread has 0.
            return {
                "order": ["root-1"],
                "posts": {"root-1": {"id": "root-1", "root_id": "", "update_at": 100}},
            }

    out = await scheduled_runner._detect_thread_change(
        _Client(),
        {
            "root_post_id": "root-1",
            "root_update_at_ms": 100,
            "reply_ids": ["a", "b"],
            "reply_update_at_ms": [200, 300],
        },
    )
    assert out is not None
    assert "verwijderd" in out


async def test_detect_thread_change_baseline_reply_missing_in_live(
    shared_session,
    user_id,
) -> None:
    """Cover line 577: same-count replies but a baseline id is missing."""

    class _Client:
        async def get_thread(self, post_id):
            # Baseline has reply 'a'; live has 'c' (different id).
            return {
                "order": ["root-1", "c"],
                "posts": {
                    "root-1": {"id": "root-1", "root_id": "", "update_at": 100},
                    "c": {"id": "c", "root_id": "root-1", "update_at": 999},
                },
            }

    out = await scheduled_runner._detect_thread_change(
        _Client(),
        {
            "root_post_id": "root-1",
            "root_update_at_ms": 100,
            "reply_ids": ["a"],
            "reply_update_at_ms": [200],
        },
    )
    assert out == "een eerdere reactie is verwijderd"


async def test_detect_thread_change_reply_edited(shared_session, user_id) -> None:
    """Cover line 580: reply still present but update_at changed."""

    class _Client:
        async def get_thread(self, post_id):
            return {
                "order": ["root-1", "a"],
                "posts": {
                    "root-1": {"id": "root-1", "root_id": "", "update_at": 100},
                    "a": {"id": "a", "root_id": "root-1", "update_at": 999},
                },
            }

    out = await scheduled_runner._detect_thread_change(
        _Client(),
        {
            "root_post_id": "root-1",
            "root_update_at_ms": 100,
            "reply_ids": ["a"],
            "reply_update_at_ms": [200],
        },
    )
    assert out == "een eerdere reactie is bewerkt"


# ---------- recover_interrupted_sends + scheduled_loop ---------------------


async def test_recover_interrupted_sends_no_rows(shared_session) -> None:
    """Cover line 612 - empty DB returns without logging."""
    await scheduled_runner.recover_interrupted_sends()
    # No exception, no rows touched.


async def test_scheduled_loop_disabled_when_dry_run_set(monkeypatch) -> None:
    """Cover lines 625-627."""
    from waggle.config import get_settings

    monkeypatch.setenv("WAGGLE_DRY_RUN", "1")
    get_settings.cache_clear()
    try:
        # Should return promptly without entering the while-True loop.
        await asyncio.wait_for(scheduled_runner.scheduled_loop(), timeout=2.0)
    finally:
        get_settings.cache_clear()


async def test_scheduled_loop_swallows_recover_failure_and_runs_tick(
    monkeypatch,
    tmp_path,
) -> None:
    """Cover lines 629-643 (recover-error catch + tick error-catch + cancel).

    We run the loop with dry_run=False (to get past the early-return),
    inject failures into recover_interrupted_sends and run_one_tick, then
    cancel the loop to exercise the asyncio.CancelledError re-raise via the
    sleep branch.
    """
    from waggle.config import get_settings

    monkeypatch.setenv("WAGGLE_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("WAGGLE_DRY_RUN", "0")
    monkeypatch.setenv("WAGGLE_ALLOWED_ORIGINS", "http://localhost:5173")
    get_settings.cache_clear()
    reset_engine_for_tests()

    # Make recover fail (line 632) and tick fail (line 639); shorten sleep.
    async def boom_recover():
        raise RuntimeError("recover boom")

    tick_calls = {"n": 0}

    async def boom_tick():
        tick_calls["n"] += 1
        raise RuntimeError("tick boom")

    monkeypatch.setattr(scheduled_runner, "recover_interrupted_sends", boom_recover)
    monkeypatch.setattr(scheduled_runner, "run_one_tick", boom_tick)
    monkeypatch.setattr(scheduled_runner, "SCHEDULED_TICK_SECONDS", 0)

    task = asyncio.create_task(scheduled_runner.scheduled_loop())
    # Yield until at least one tick has been attempted.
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


async def test_scheduled_loop_propagates_cancel_during_tick(
    monkeypatch,
    tmp_path,
) -> None:
    """Cover line 637: run_one_tick raises CancelledError -> re-raised."""
    from waggle.config import get_settings

    monkeypatch.setenv("WAGGLE_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("WAGGLE_DRY_RUN", "0")
    monkeypatch.setenv("WAGGLE_ALLOWED_ORIGINS", "http://localhost:5173")
    get_settings.cache_clear()
    reset_engine_for_tests()

    async def noop_recover():
        return None

    async def cancelling_tick():
        raise asyncio.CancelledError

    monkeypatch.setattr(scheduled_runner, "recover_interrupted_sends", noop_recover)
    monkeypatch.setattr(scheduled_runner, "run_one_tick", cancelling_tick)
    monkeypatch.setattr(scheduled_runner, "SCHEDULED_TICK_SECONDS", 0)

    with pytest.raises(asyncio.CancelledError):
        await scheduled_runner.scheduled_loop()

    get_settings.cache_clear()
    reset_engine_for_tests()


async def test_handle_token_invalid_op_without_account_id(
    shared_session,
    user_id,
) -> None:
    """A SENDING op with no account_id (legacy row) still fails cleanly; the
    account-marking is skipped (the `if op.account_id` falsy branch)."""
    card = await _seed_card(shared_session, user_id, source_id="legacy-card")
    op = await _seed_op(
        shared_session, card, state=OutgoingState.SENDING, content="x", account_id=None
    )
    await shared_session.commit()

    await scheduled_runner._handle_token_invalid([op.id])

    await shared_session.refresh(op)
    assert op.state == OutgoingState.FAILED
    assert op.cancellation_reason == CancellationReason.TOKEN_EXPIRED


async def test_settle_sent_keeps_a_ref_that_a_live_draft_still_shares(
    shared_session,
    user_id,
    monkeypatch,
) -> None:
    """A sent scheduled post must not wipe a file a draft is still holding.

    Scheduling does not delete the card's draft, so a draft row and the scheduled row
    can point at the same parked file. When the scheduled post fires, deleting the ref
    unconditionally would take the draft's attachment with it - the exact bug wipe_done
    was hardened against. _settle_sent must route through _delete_orphan_refs.
    """

    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)

    stored = outgoing_files.store_upload(
        user_id=user_id, filename="shared.txt", content=b"keep me", mime="text/plain"
    )
    shared_file = {
        "ref": stored.ref,
        "name": stored.name,
        "mime": stored.mime,
        "size": stored.size,
    }

    # A live draft holding the ref...
    draft = OutgoingPost(
        card_id=card.id,
        user_id=user_id,
        account_id=account.id,
        state=OutgoingState.DRAFT,
        content="draft with attachment",
        files=[shared_file],
    )
    shared_session.add(draft)
    # ...and a scheduled row about to fire, holding the same ref.
    scheduled = await _seed_op(shared_session, card, files=[dict(shared_file)])
    await shared_session.commit()

    async def fake_create(
        self, *, channel_id, message, root_id=None, file_ids=None, pending_post_id=None
    ):
        return MMPost(
            id="sent-post",
            channel_id=channel_id,
            user_id="u1",
            message=message,
            create_at_ms=1,
            root_id=root_id or "",
            update_at_ms=1,
        )

    monkeypatch.setattr(mm_module.MattermostClient, "create_post", fake_create)

    async def fake_upload(self, *, channel_id, filename, content):
        return MMFileUploaded(id="mm-1", name=filename, mime_type="text/plain", size=len(content))

    monkeypatch.setattr(mm_module.MattermostClient, "upload_file", fake_upload)

    await scheduled_runner.run_one_tick()

    # The scheduled row sent, and the shared file is still on disk for the draft.
    await shared_session.refresh(scheduled)
    assert scheduled.state == OutgoingState.SENT
    assert outgoing_files.stat_ref(stored.ref, user_id).name == "shared.txt"


async def test_process_one_skips_when_card_deleted_but_row_survives(
    shared_session, user_id
) -> None:
    """card_id set but the card is gone - a mid-tick race the ON DELETE CASCADE
    normally prevents. The defensive guard returns and leaves the row for later."""
    from sqlalchemy import delete

    from tests.conftest import fk_checks_disabled

    account = await _seed_account(shared_session, user_id)
    card = await _seed_card(shared_session, user_id, account_id=account.id)
    op = await _seed_op(shared_session, card, state=OutgoingState.SENDING)
    await shared_session.commit()

    async with fk_checks_disabled(shared_session):
        await shared_session.execute(delete(Card).where(Card.id == card.id))
        await shared_session.commit()

    class _DummyClient:
        pass

    await scheduled_runner._process_one(_DummyClient(), card.id, op.id)
    await shared_session.refresh(op)
    assert op.state == OutgoingState.SENDING  # untouched


async def test_new_message_row_is_sent_using_its_own_channel(
    shared_session, user_id, monkeypatch
) -> None:
    """A new-message scheduled row sends via its own channel_id, with no thread root
    and no card-peer baseline patch."""
    account = await _seed_account(shared_session, user_id)
    op = OutgoingPost(
        user_id=user_id,
        card_id=None,
        account_id=account.id,
        channel_id="c" * 26,
        channel_type="O",
        state=OutgoingState.SCHEDULED,
        content="nieuw bericht",
        scheduled_at=datetime.now(UTC) - timedelta(seconds=1),
        sequence=0,
        files=[],
    )
    shared_session.add(op)
    await shared_session.flush()
    await shared_session.commit()

    captured: dict = {}

    async def fake_create(
        self, *, channel_id, message, root_id=None, file_ids=None, pending_post_id=None
    ):
        captured["channel_id"] = channel_id
        captured["root_id"] = root_id
        return MMPost(
            id="p",
            channel_id=channel_id,
            user_id="u1",
            message=message,
            create_at_ms=1,
            root_id=root_id or "",
            update_at_ms=1,
        )

    monkeypatch.setattr(mm_module.MattermostClient, "create_post", fake_create)

    await scheduled_runner.run_one_tick()

    await shared_session.refresh(op)
    assert op.state == OutgoingState.SENT
    assert captured["channel_id"] == "c" * 26  # from the row, not a card
    assert captured["root_id"] is None  # new-message: not a reply, no thread root
