"""Unit tests for settings_service.mark_hint_seen."""

import pytest

from waggle.services import settings_service


async def test_mark_hint_seen_appends_and_is_idempotent(session, user_id) -> None:
    row = await settings_service.mark_hint_seen(session, user_id, "hint.token.v1")
    assert row.hints_seen == ["hint.token.v1"]
    # Second call must not duplicate.
    row = await settings_service.mark_hint_seen(session, user_id, "hint.token.v1")
    assert row.hints_seen == ["hint.token.v1"]


async def test_mark_hint_seen_rejects_unknown_key(session, user_id) -> None:
    with pytest.raises(ValueError):
        await settings_service.mark_hint_seen(session, user_id, "hint.bogus.v9")


async def test_reset_hints_seen_clears_list(session, user_id) -> None:
    await settings_service.mark_hint_seen(session, user_id, "hint.token.v1")
    row = await settings_service.reset_hints_seen(session, user_id)
    assert row.hints_seen == []
    # Idempotent: resetting an already-empty list is a no-op.
    row = await settings_service.reset_hints_seen(session, user_id)
    assert row.hints_seen == []
