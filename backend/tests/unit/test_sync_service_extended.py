"""Extended unit tests for waggle.services.sync_service.

Covers branches that are not exercised by the existing happy-path
integration suite:

- early exits when account meta is missing or base_url is unsafe
- token-invalid + generic exception paths in sync_mattermost
- bulk-fetch failure error reporting
- new-post import path including metadata-fetch failure
- refresh path edge cases (missing post, non-int stored update_at, refresh
  metadata fetch failure, first-team fallback when channel has no team)
- auto-complete skip paths (already completed, cleanup status engaged)
- token-invalid + generic error during the auto-complete probe
- retry_cleanup short-circuits (account=None, missing meta, invalid base_url)
- retry_cleanup token-invalid + generic-error branches and backoff skip
- run_sync, run_full_cycle and run_provider_sync wrappers (incl. unsupported
  provider and missing/expired account paths)
"""

from __future__ import annotations

import os
from datetime import UTC, datetime, timedelta
from typing import Any

from waggle.crypto import encrypt_token
from waggle.integrations import mattermost as mm_module
from waggle.integrations.mattermost import (
    MattermostError,
    MattermostTokenInvalidError,
)
from waggle.models import Card, ConnectedAccount
from waggle.services import sync_service

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


async def _seed_account(
    session,
    user_id: str,
    *,
    base_url: str = "https://mm.example/api/v4",
    mm_user_id: str | None = "u1",
    status: str = "ok",
) -> ConnectedAccount:
    secret = os.environ["WAGGLE_SECRET_KEY"]
    meta: dict[str, Any] = {}
    if mm_user_id is not None:
        meta["user_id"] = mm_user_id
    if base_url is not None:
        meta["base_url"] = base_url
    account = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url=base_url if base_url is not None else "",
        token_encrypted=encrypt_token("placeholder-token-12345", secret),
        status=status,
        status_detail=None,
        meta=meta,
    )
    session.add(account)
    await session.flush()
    return account


def _mk_post(
    post_id: str,
    *,
    create_at_ms: int = 1_700_000_000_000,
    update_at_ms: int = 0,
    user_id: str = "u-author",
    channel_id: str = "c1",
) -> mm_module.MMPost:
    return mm_module.MMPost(
        id=post_id,
        channel_id=channel_id,
        user_id=user_id,
        message="hi",
        create_at_ms=create_at_ms,
        root_id=None,
        files=[],
        reply_count=0,
        update_at_ms=update_at_ms,
    )


def _install_minimal_stubs(
    monkeypatch,
    *,
    flagged_ids: list[str] | None = None,
    posts: dict[str, mm_module.MMPost] | None = None,
    post_exists_map: dict[str, bool] | None = None,
    list_flagged_raises: BaseException | None = None,
    bulk_raises: BaseException | None = None,
    channel_team_id: str | None = "t1",
    metadata_raises: BaseException | None = None,
    refresh_metadata_raises: BaseException | None = None,
    post_exists_raises: BaseException | None = None,
    unsave_raises: BaseException | None = None,
):
    """Install MattermostClient stubs.

    Each side-effect can be customised via the corresponding kwarg. Defaults
    are happy-path stubs that return data shaped like the real API.
    """

    posts = posts or {}
    flagged_ids = flagged_ids or []
    post_exists_map = post_exists_map or {}
    refresh_call_seen = {"new_done": False}

    async def fake_list_flagged(self, user_id):
        if list_flagged_raises is not None:
            raise list_flagged_raises
        return list(flagged_ids)

    async def fake_get_posts_bulk(self, post_ids):
        if bulk_raises is not None:
            raise bulk_raises
        return {pid: posts[pid] for pid in post_ids if pid in posts}

    async def fake_get_channel(self, channel_id, ttl=3600.0):
        # On the very first call (new posts loop) optionally raise; flag the
        # state so the refresh loop can also use a separate raise hook.
        if metadata_raises is not None and not refresh_call_seen["new_done"]:
            raise metadata_raises
        if refresh_metadata_raises is not None and refresh_call_seen["new_done"]:
            raise refresh_metadata_raises
        return mm_module.MMChannel(
            id=channel_id,
            name="dev",
            display_name="Dev",
            team_id=channel_team_id or "",
            type="O",
        )

    async def fake_get_team_name(self, team_id, ttl=3600.0):
        return "team" if team_id else ""

    async def fake_first_team(self, ttl=3600.0):
        return "fallback-team"

    async def fake_user_short(self, user_id, ttl=3600.0):
        # Mark "new posts loop done" once we have served at least one user
        # lookup, so subsequent get_channel calls fall to the refresh hook.
        refresh_call_seen["new_done"] = True
        return mm_module.MMUserShort(id=user_id, username="u", display_name="User")

    async def fake_post_exists(self, post_id):
        if post_exists_raises is not None:
            raise post_exists_raises
        return post_exists_map.get(post_id, True)

    async def fake_unsave(self, user_id, post_id):
        if unsave_raises is not None:
            raise unsave_raises
        return

    monkeypatch.setattr(mm_module.MattermostClient, "list_flagged_post_ids", fake_list_flagged)
    monkeypatch.setattr(mm_module.MattermostClient, "get_posts_bulk", fake_get_posts_bulk)
    monkeypatch.setattr(mm_module.MattermostClient, "get_channel", fake_get_channel)
    monkeypatch.setattr(mm_module.MattermostClient, "get_team_name", fake_get_team_name)
    monkeypatch.setattr(mm_module.MattermostClient, "get_my_first_team_name", fake_first_team)
    monkeypatch.setattr(mm_module.MattermostClient, "get_user_short", fake_user_short)
    monkeypatch.setattr(mm_module.MattermostClient, "post_exists", fake_post_exists)
    monkeypatch.setattr(mm_module.MattermostClient, "unsave_post", fake_unsave)


# ---------------------------------------------------------------------------
# sync_mattermost - early exits
# ---------------------------------------------------------------------------


async def test_sync_mattermost_missing_user_id(session, user_id) -> None:
    account = await _seed_account(session, user_id, mm_user_id=None)
    secret = os.environ["WAGGLE_SECRET_KEY"]

    result = await sync_service.sync_mattermost(session, account, secret)

    assert result.errors == ["account missing user_id/base_url"]
    assert result.imported == 0
    assert result.auto_completed == 0


async def test_sync_mattermost_missing_base_url(session, user_id) -> None:
    account = await _seed_account(session, user_id, base_url=None)
    secret = os.environ["WAGGLE_SECRET_KEY"]

    result = await sync_service.sync_mattermost(session, account, secret)

    assert result.errors == ["account missing user_id/base_url"]


# ---------------------------------------------------------------------------
# sync_mattermost - flagged-list error paths
# ---------------------------------------------------------------------------


async def test_sync_mattermost_token_invalid_marks_account(session, user_id, monkeypatch) -> None:
    account = await _seed_account(session, user_id)
    secret = os.environ["WAGGLE_SECRET_KEY"]

    _install_minimal_stubs(
        monkeypatch,
        list_flagged_raises=MattermostTokenInvalidError("token invalid"),
    )

    result = await sync_service.sync_mattermost(session, account, secret)

    assert "token invalid" in result.errors
    await session.refresh(account)
    assert account.status == "expired"
    assert account.status_detail == "token invalid"


async def test_sync_mattermost_generic_error_in_flagged_list(session, user_id, monkeypatch) -> None:
    account = await _seed_account(session, user_id)
    secret = os.environ["WAGGLE_SECRET_KEY"]

    _install_minimal_stubs(
        monkeypatch,
        list_flagged_raises=RuntimeError("kaboem"),
    )

    result = await sync_service.sync_mattermost(session, account, secret)

    # Allowlist sanitizer reduces unknown exceptions to class name only.
    assert result.errors == ["RuntimeError"]
    await session.refresh(account)
    # Account is NOT marked expired on a generic error.
    assert account.status == "ok"


# ---------------------------------------------------------------------------
# sync_mattermost - bulk-fetch failure
# ---------------------------------------------------------------------------


async def test_sync_mattermost_bulk_fetch_failure_logs_and_continues(
    session, user_id, monkeypatch
) -> None:
    account = await _seed_account(session, user_id)
    secret = os.environ["WAGGLE_SECRET_KEY"]

    _install_minimal_stubs(
        monkeypatch,
        flagged_ids=["p1"],
        bulk_raises=MattermostError("bulk failed: HTTP 503"),
    )

    result = await sync_service.sync_mattermost(session, account, secret)

    # Bulk failure is recorded as an error but does not abort sync.
    assert "bulk failed: HTTP 503" in result.errors
    assert result.imported == 0


# ---------------------------------------------------------------------------
# sync_mattermost - new posts: metadata-fetch failure path
# ---------------------------------------------------------------------------


async def test_sync_mattermost_metadata_fetch_failure_skips_post(
    session, user_id, monkeypatch
) -> None:
    account = await _seed_account(session, user_id)
    secret = os.environ["WAGGLE_SECRET_KEY"]

    _install_minimal_stubs(
        monkeypatch,
        flagged_ids=["p-new"],
        posts={"p-new": _mk_post("p-new")},
        metadata_raises=RuntimeError("net flake"),
    )

    result = await sync_service.sync_mattermost(session, account, secret)

    assert result.imported == 0
    assert "RuntimeError" in result.errors


async def test_sync_mattermost_dm_channel_uses_first_team_fallback(
    session, user_id, monkeypatch
) -> None:
    """When channel.team_id is empty (DM/GM), fall back to the user's first team."""
    account = await _seed_account(session, user_id)
    secret = os.environ["WAGGLE_SECRET_KEY"]

    _install_minimal_stubs(
        monkeypatch,
        flagged_ids=["p-dm"],
        posts={"p-dm": _mk_post("p-dm")},
        channel_team_id="",  # DM/GM has no team
    )

    result = await sync_service.sync_mattermost(session, account, secret)

    assert result.imported == 1


# ---------------------------------------------------------------------------
# sync_mattermost - refresh path edge cases
# ---------------------------------------------------------------------------


async def test_sync_mattermost_refresh_skips_when_post_missing_in_bulk(
    session, user_id, monkeypatch
) -> None:
    """If the bulk fetch did not return a known card's post (rare race),
    the refresh loop should silently continue."""
    account = await _seed_account(session, user_id)
    secret = os.environ["WAGGLE_SECRET_KEY"]

    # Pre-existing card that is still flagged.
    card = Card(
        user_id=account.user_id,
        account_id=account.id,
        source="mattermost",
        source_id="p-known",
        track="inbox",
        position=100,
        source_data={"update_at_ms": 1},
    )
    session.add(card)
    await session.flush()

    _install_minimal_stubs(
        monkeypatch,
        flagged_ids=["p-known"],
        posts={},  # bulk returns empty
    )

    result = await sync_service.sync_mattermost(session, account, secret)

    assert result.updated == 0


async def test_sync_mattermost_refresh_with_legacy_card_no_update_at(
    session, user_id, monkeypatch
) -> None:
    """Legacy card (stored update_at_ms missing/non-int) is treated as 0
    so the very next sync refreshes its source_data."""
    account = await _seed_account(session, user_id)
    secret = os.environ["WAGGLE_SECRET_KEY"]

    card = Card(
        user_id=account.user_id,
        account_id=account.id,
        source="mattermost",
        source_id="p-legacy",
        track="inbox",
        position=100,
        # No update_at_ms key, so stored becomes 0 via the non-int branch.
        source_data={"message": "old"},
    )
    session.add(card)
    await session.flush()

    fresh_post = _mk_post("p-legacy", update_at_ms=42)
    _install_minimal_stubs(
        monkeypatch,
        flagged_ids=["p-legacy"],
        posts={"p-legacy": fresh_post},
    )

    result = await sync_service.sync_mattermost(session, account, secret)
    await session.refresh(card)

    assert result.updated == 1
    assert card.source_data["update_at_ms"] == 42


async def test_sync_mattermost_refresh_metadata_error_skips_card(
    session, user_id, monkeypatch
) -> None:
    """If the metadata fetch fails for a refresh candidate the loop logs
    a warning and continues, not updating the card."""
    account = await _seed_account(session, user_id)
    secret = os.environ["WAGGLE_SECRET_KEY"]

    card = Card(
        user_id=account.user_id,
        account_id=account.id,
        source="mattermost",
        source_id="p-refresh",
        track="inbox",
        position=100,
        source_data={"update_at_ms": 1, "message": "old"},
    )
    session.add(card)
    await session.flush()

    fresh_post = _mk_post("p-refresh", update_at_ms=999)
    _install_minimal_stubs(
        monkeypatch,
        flagged_ids=["p-refresh"],
        posts={"p-refresh": fresh_post},
        # The new-posts loop is a no-op (card already exists), so the very
        # first get_channel call comes from the refresh loop. Trigger metadata
        # raise on that call directly.
        metadata_raises=RuntimeError("flap"),
    )

    result = await sync_service.sync_mattermost(session, account, secret)

    assert result.updated == 0
    assert "RuntimeError" in result.errors


async def test_sync_mattermost_refresh_dm_uses_first_team(session, user_id, monkeypatch) -> None:
    """The refresh loop's DM-fallback branch (line 283) when channel has no team."""
    account = await _seed_account(session, user_id)
    secret = os.environ["WAGGLE_SECRET_KEY"]

    card = Card(
        user_id=account.user_id,
        account_id=account.id,
        source="mattermost",
        source_id="p-dm-refresh",
        track="inbox",
        position=100,
        source_data={"update_at_ms": 1},
    )
    session.add(card)
    await session.flush()

    fresh_post = _mk_post("p-dm-refresh", update_at_ms=2)
    _install_minimal_stubs(
        monkeypatch,
        flagged_ids=["p-dm-refresh"],
        posts={"p-dm-refresh": fresh_post},
        channel_team_id="",  # DM-shaped channel
    )

    result = await sync_service.sync_mattermost(session, account, secret)
    assert result.updated == 1


# ---------------------------------------------------------------------------
# sync_mattermost - auto-complete skip and probe branches
# ---------------------------------------------------------------------------


async def test_sync_mattermost_skips_already_completed_card(session, user_id, monkeypatch) -> None:
    """Cards with completed_at set are not re-evaluated for auto-complete."""
    account = await _seed_account(session, user_id)
    secret = os.environ["WAGGLE_SECRET_KEY"]

    completed = Card(
        user_id=account.user_id,
        account_id=account.id,
        source="mattermost",
        source_id="p-old",
        track="inbox",
        position=100,
        completed_at=datetime.now(UTC),
        source_data={"update_at_ms": 1},
    )
    session.add(completed)
    await session.flush()

    _install_minimal_stubs(monkeypatch, flagged_ids=[])

    result = await sync_service.sync_mattermost(session, account, secret)
    assert result.auto_completed == 0


async def test_sync_mattermost_skips_card_with_engaged_cleanup(
    session, user_id, monkeypatch
) -> None:
    """A card whose cleanup_status is no longer 'not_applicable' is left alone."""
    account = await _seed_account(session, user_id)
    secret = os.environ["WAGGLE_SECRET_KEY"]

    card = Card(
        user_id=account.user_id,
        account_id=account.id,
        source="mattermost",
        source_id="p-cleanup",
        track="inbox",
        position=100,
        cleanup_status="pending",
        source_data={"update_at_ms": 1},
    )
    session.add(card)
    await session.flush()

    _install_minimal_stubs(monkeypatch, flagged_ids=[])

    result = await sync_service.sync_mattermost(session, account, secret)
    assert result.auto_completed == 0


async def test_sync_mattermost_post_exists_token_invalid_breaks_loop(
    session, user_id, monkeypatch
) -> None:
    account = await _seed_account(session, user_id)
    secret = os.environ["WAGGLE_SECRET_KEY"]

    card = Card(
        user_id=account.user_id,
        account_id=account.id,
        source="mattermost",
        source_id="p-test",
        track="inbox",
        position=100,
        source_data={"update_at_ms": 1},
    )
    session.add(card)
    await session.flush()

    _install_minimal_stubs(
        monkeypatch,
        flagged_ids=[],
        post_exists_raises=MattermostTokenInvalidError("token died"),
    )

    result = await sync_service.sync_mattermost(session, account, secret)

    assert "token invalid" in result.errors
    await session.refresh(account)
    assert account.status == "expired"


async def test_sync_mattermost_post_exists_generic_error_defaults_to_present(
    session, user_id, monkeypatch
) -> None:
    """Generic error in post_exists falls back to 'present' = externally_unsaved."""
    account = await _seed_account(session, user_id)
    secret = os.environ["WAGGLE_SECRET_KEY"]

    card = Card(
        user_id=account.user_id,
        account_id=account.id,
        source="mattermost",
        source_id="p-flake",
        track="inbox",
        position=100,
        source_data={"update_at_ms": 1},
    )
    session.add(card)
    await session.flush()

    _install_minimal_stubs(
        monkeypatch,
        flagged_ids=[],
        post_exists_raises=RuntimeError("net flake"),
    )

    result = await sync_service.sync_mattermost(session, account, secret)
    await session.refresh(card)

    assert result.auto_completed == 1
    assert card.source_data["auto_done_reason"] == "externally_unsaved"


# ---------------------------------------------------------------------------
# retry_cleanup - early exits + branches
# ---------------------------------------------------------------------------


async def test_retry_cleanup_account_none_returns_empty() -> None:
    secret = os.environ["WAGGLE_SECRET_KEY"]
    # session arg ignored on the early-exit path; pass None.
    result = await sync_service.retry_cleanup(None, None, secret)
    assert result.cleanup_succeeded == 0
    assert result.cleanup_failed == 0


async def test_retry_cleanup_account_not_ok_returns_empty(session, user_id) -> None:
    account = await _seed_account(session, user_id, status="expired")
    secret = os.environ["WAGGLE_SECRET_KEY"]

    result = await sync_service.retry_cleanup(session, account, secret)
    assert result.cleanup_succeeded == 0
    assert result.cleanup_failed == 0


async def test_retry_cleanup_missing_meta(session, user_id) -> None:
    account = await _seed_account(session, user_id, mm_user_id=None)
    secret = os.environ["WAGGLE_SECRET_KEY"]

    result = await sync_service.retry_cleanup(session, account, secret)
    assert result.cleanup_succeeded == 0


async def test_retry_cleanup_skips_within_backoff_window(session, user_id, monkeypatch) -> None:
    account = await _seed_account(session, user_id)
    secret = os.environ["WAGGLE_SECRET_KEY"]

    now = datetime.now(UTC)
    card = Card(
        user_id=account.user_id,
        account_id=account.id,
        source="mattermost",
        source_id="p-backoff",
        track="inbox",
        completed_at=now,
        position=100,
        cleanup_status="failed",
        cleanup_attempts=2,
        # Last attempt 1 minute ago; backoff for 2 attempts = 4 minutes -> still inside window.
        cleanup_last_attempt_at=now - timedelta(minutes=1),
        source_data={},
    )
    session.add(card)
    await session.flush()

    _install_minimal_stubs(monkeypatch)

    result = await sync_service.retry_cleanup(session, account, secret)
    # No new attempt because the card is still inside its backoff window.
    assert result.cleanup_succeeded == 0
    assert result.cleanup_failed == 0


async def test_retry_cleanup_token_invalid_marks_expired(session, user_id, monkeypatch) -> None:
    account = await _seed_account(session, user_id)
    secret = os.environ["WAGGLE_SECRET_KEY"]

    card = Card(
        user_id=account.user_id,
        account_id=account.id,
        source="mattermost",
        source_id="p-badtoken",
        track="inbox",
        completed_at=datetime.now(UTC),
        position=100,
        cleanup_status="pending",
        source_data={},
    )
    session.add(card)
    await session.flush()

    _install_minimal_stubs(
        monkeypatch,
        unsave_raises=MattermostTokenInvalidError("token invalid"),
    )

    result = await sync_service.retry_cleanup(session, account, secret)
    await session.refresh(account)
    assert account.status == "expired"
    assert result.cleanup_succeeded == 0


async def test_retry_cleanup_generic_error_increments_attempts(
    session, user_id, monkeypatch
) -> None:
    account = await _seed_account(session, user_id)
    secret = os.environ["WAGGLE_SECRET_KEY"]

    card = Card(
        user_id=account.user_id,
        account_id=account.id,
        source="mattermost",
        source_id="p-flake",
        track="inbox",
        completed_at=datetime.now(UTC),
        position=100,
        cleanup_status="pending",
        cleanup_attempts=7,  # one more failure -> threshold 8 = mark failed
        source_data={},
    )
    session.add(card)
    await session.flush()

    _install_minimal_stubs(
        monkeypatch,
        unsave_raises=RuntimeError("oops"),
    )

    result = await sync_service.retry_cleanup(session, account, secret)
    await session.refresh(card)

    assert result.cleanup_failed == 1
    assert card.cleanup_status == "failed"
    assert card.cleanup_attempts == 8
    assert card.cleanup_last_error == "RuntimeError"


async def test_retry_cleanup_skips_invalid_base_url(session, user_id) -> None:
    account = await _seed_account(session, user_id, base_url="http://169.254.169.254")
    secret = os.environ["WAGGLE_SECRET_KEY"]

    result = await sync_service.retry_cleanup(session, account, secret)
    assert result.cleanup_succeeded == 0


# ---------------------------------------------------------------------------
# run_sync / run_full_cycle / run_provider_sync wrappers
# ---------------------------------------------------------------------------


async def test_run_sync_skips_when_account_not_ok(session, user_id, monkeypatch) -> None:
    account = await _seed_account(session, user_id, status="expired")
    secret = os.environ["WAGGLE_SECRET_KEY"]

    _install_minimal_stubs(monkeypatch)

    results = await sync_service.run_sync(session, account, secret)
    # No sync_mattermost / retry_cleanup calls: empty results list.
    assert results == []


async def test_run_sync_runs_sync_and_cleanup(session, user_id, monkeypatch) -> None:
    account = await _seed_account(session, user_id)
    secret = os.environ["WAGGLE_SECRET_KEY"]

    _install_minimal_stubs(monkeypatch, flagged_ids=[])

    results = await sync_service.run_sync(session, account, secret)
    assert len(results) == 2
    assert results[0].provider == "mattermost"


async def test_run_full_cycle_skips_expired_accounts(session, user_id, monkeypatch) -> None:
    # Seed two accounts: one OK and one expired.
    ok_account = await _seed_account(session, user_id)
    # A second account row needs a different user_id (unique constraint).
    from waggle.config import DEV_SYNTHETIC_OIDC_SUB
    from waggle.models import User
    from waggle.models.base import utcnow

    other_user = User(
        oidc_sub=DEV_SYNTHETIC_OIDC_SUB + "-extra",
        email="x@example.com",
        terms_accepted_at=utcnow(),
        terms_version=1,
    )
    session.add(other_user)
    await session.flush()
    await _seed_account(session, other_user.id, status="expired")

    secret = os.environ["WAGGLE_SECRET_KEY"]
    _install_minimal_stubs(monkeypatch, flagged_ids=[])

    results = await sync_service.run_full_cycle(session, secret)
    # Only the OK account contributes (sync + cleanup = 2 results).
    assert len(results) == 2
    assert ok_account.status == "ok"


async def test_run_provider_sync_unsupported_provider(session, user_id) -> None:
    secret = os.environ["WAGGLE_SECRET_KEY"]
    result = await sync_service.run_provider_sync(session, user_id, "slack", secret)
    assert result.errors == ["unsupported provider"]
    assert result.provider == "slack"


async def test_run_provider_sync_no_account(session, user_id) -> None:
    secret = os.environ["WAGGLE_SECRET_KEY"]
    result = await sync_service.run_provider_sync(session, user_id, "mattermost", secret)
    assert "no account or expired" in result.errors


async def test_run_provider_sync_expired_account(session, user_id) -> None:
    await _seed_account(session, user_id, status="expired")
    secret = os.environ["WAGGLE_SECRET_KEY"]
    result = await sync_service.run_provider_sync(session, user_id, "mattermost", secret)
    # Multi-server: a present-but-expired server is skipped, not blocking.
    # No sync work happens and no error is raised for it.
    assert result.imported == 0
    assert result.updated == 0
    assert result.auto_completed == 0
    assert result.errors == []


async def test_run_provider_sync_happy_path(session, user_id, monkeypatch) -> None:
    await _seed_account(session, user_id)
    secret = os.environ["WAGGLE_SECRET_KEY"]
    _install_minimal_stubs(monkeypatch, flagged_ids=[])

    result = await sync_service.run_provider_sync(session, user_id, "mattermost", secret)
    assert result.provider == "mattermost"
    assert result.errors == []


# ---------------------------------------------------------------------------
# Defensive: sync_mattermost happy path with a single new post must run
# the entire new-post import block (lines 236-262).
# ---------------------------------------------------------------------------


async def test_sync_mattermost_new_post_import_full_path(session, user_id, monkeypatch) -> None:
    account = await _seed_account(session, user_id)
    secret = os.environ["WAGGLE_SECRET_KEY"]

    _install_minimal_stubs(
        monkeypatch,
        flagged_ids=["p-fresh"],
        posts={"p-fresh": _mk_post("p-fresh")},
    )

    result = await sync_service.sync_mattermost(session, account, secret)
    assert result.imported == 1
    # Account is marked verified after a successful cycle.
    await session.refresh(account)
    assert account.last_verified_at is not None
    assert account.status == "ok"


# ---------------------------------------------------------------------------
# sync_mattermost - SSRF guard hits the unsafe-base-url branch
# ---------------------------------------------------------------------------


async def test_sync_mattermost_unsafe_base_url(session, user_id) -> None:
    """Validates the validate_base_url_safe() ValueError branch in sync_mattermost."""
    account = await _seed_account(session, user_id, base_url="http://169.254.169.254")
    secret = os.environ["WAGGLE_SECRET_KEY"]

    result = await sync_service.sync_mattermost(session, account, secret)
    assert result.errors == ["base_url invalid"]
    assert result.imported == 0


# ---------------------------------------------------------------------------
# sync_mattermost - update_at unchanged: skip refresh continue branch (line 278)
# ---------------------------------------------------------------------------


async def test_sync_mattermost_refresh_skips_when_update_at_unchanged(
    session, user_id, monkeypatch
) -> None:
    account = await _seed_account(session, user_id)
    secret = os.environ["WAGGLE_SECRET_KEY"]

    card = Card(
        user_id=account.user_id,
        account_id=account.id,
        source="mattermost",
        source_id="p-stable",
        track="inbox",
        position=100,
        source_data={"update_at_ms": 100, "message": "keep"},
    )
    session.add(card)
    await session.flush()

    # Post with the same update_at_ms triggers the early-continue path.
    same_post = _mk_post("p-stable", update_at_ms=100)
    _install_minimal_stubs(
        monkeypatch,
        flagged_ids=["p-stable"],
        posts={"p-stable": same_post},
    )

    result = await sync_service.sync_mattermost(session, account, secret)
    assert result.updated == 0


# ---------------------------------------------------------------------------
# retry_cleanup - additional branches
# ---------------------------------------------------------------------------


async def test_retry_cleanup_succeeds_no_prior_attempt(session, user_id, monkeypatch) -> None:
    """Path: candidate has no last_attempt -> skips backoff check, succeeds."""
    account = await _seed_account(session, user_id)
    secret = os.environ["WAGGLE_SECRET_KEY"]

    card = Card(
        user_id=account.user_id,
        account_id=account.id,
        source="mattermost",
        source_id="p-first-try",
        track="inbox",
        completed_at=datetime.now(UTC),
        position=100,
        cleanup_status="pending",
        cleanup_attempts=0,
        cleanup_last_attempt_at=None,
        source_data={},
    )
    session.add(card)
    await session.flush()

    _install_minimal_stubs(monkeypatch)  # default unsave returns success

    result = await sync_service.retry_cleanup(session, account, secret)
    await session.refresh(card)
    assert result.cleanup_succeeded == 1
    assert card.cleanup_status == "succeeded"
    assert card.cleanup_last_error is None


async def test_retry_cleanup_after_backoff_passed_succeeds(session, user_id, monkeypatch) -> None:
    """Path: prior attempt + backoff passed -> 416 evaluates False, fall to try."""
    account = await _seed_account(session, user_id)
    secret = os.environ["WAGGLE_SECRET_KEY"]

    card = Card(
        user_id=account.user_id,
        account_id=account.id,
        source="mattermost",
        source_id="p-after-window",
        track="inbox",
        completed_at=datetime.now(UTC),
        position=100,
        cleanup_status="pending",
        cleanup_attempts=1,
        # Last attempt 24 hours ago -> well past 2-min backoff.
        cleanup_last_attempt_at=datetime.now(UTC) - timedelta(hours=24),
        source_data={},
    )
    session.add(card)
    await session.flush()

    _install_minimal_stubs(monkeypatch)

    result = await sync_service.retry_cleanup(session, account, secret)
    assert result.cleanup_succeeded == 1


async def test_retry_cleanup_generic_error_below_threshold(session, user_id, monkeypatch) -> None:
    """A failure that brings attempts to e.g. 3 keeps cleanup_status='pending'."""
    account = await _seed_account(session, user_id)
    secret = os.environ["WAGGLE_SECRET_KEY"]

    card = Card(
        user_id=account.user_id,
        account_id=account.id,
        source="mattermost",
        source_id="p-some-failure",
        track="inbox",
        completed_at=datetime.now(UTC),
        position=100,
        cleanup_status="pending",
        cleanup_attempts=2,
        cleanup_last_attempt_at=None,
        source_data={},
    )
    session.add(card)
    await session.flush()

    _install_minimal_stubs(
        monkeypatch,
        unsave_raises=RuntimeError("temp"),
    )

    result = await sync_service.retry_cleanup(session, account, secret)
    await session.refresh(card)

    assert result.cleanup_failed == 1
    # Still pending; we only switch to 'failed' at >= 8 attempts.
    assert card.cleanup_status == "pending"
    assert card.cleanup_attempts == 3


# ---------------------------------------------------------------------------
# _sanitize_error - remaining lines (64, 70)
# ---------------------------------------------------------------------------


def test_sanitize_error_mattermost_class_name_for_unknown_detail() -> None:
    """A MattermostError whose detail does not match the curated shape is
    reduced to the bare class name (line 64)."""
    err = MattermostError("something internal happened")
    assert sync_service._sanitize_error(err) == "MattermostError"


def test_sanitize_error_httpx_with_status_returns_class_and_status() -> None:
    """An httpx-like error exposing .response.status_code surfaces as
    '<ClassName>: HTTP <status>' (line 70)."""

    class _Resp:
        status_code = 404

    class _BoomError(Exception):
        response = _Resp()

    assert sync_service._sanitize_error(_BoomError("x")) == "_BoomError: HTTP 404"
