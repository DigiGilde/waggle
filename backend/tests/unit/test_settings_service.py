"""Unit tests for settings_service defaults."""

import asyncio

from sqlalchemy import func, inspect, select, text

from waggle.db import get_session_factory
from waggle.models import SettingsRow, User
from waggle.services import settings_service


async def test_new_settings_row_defaults_to_90_days(session, user_id) -> None:
    """A fresh row opts in to cleanup; the migration is what turns it off for
    accounts that already existed."""
    row = await settings_service.get_settings_row(session, user_id)

    assert row.retention_finished_posts_days == 90
    assert row.retention_completed_cards_days == 90


async def test_update_settings_leaves_retention_untouched_when_not_passed(session, user_id) -> None:
    """Saving the theme must not silently switch cleanup off."""
    from waggle.services import settings_service

    await settings_service.update_settings(session, user_id, theme="dark")
    row = await settings_service.get_settings_row(session, user_id)

    assert row.retention_finished_posts_days == 90
    assert row.retention_completed_cards_days == 90


async def test_update_settings_can_switch_retention_off(session, user_id) -> None:
    """None is a real value here, distinct from 'not supplied'."""
    from waggle.services import settings_service

    await settings_service.update_settings(session, user_id, retention_finished_posts_days=None)
    row = await settings_service.get_settings_row(session, user_id)

    assert row.retention_finished_posts_days is None
    assert row.retention_completed_cards_days == 90


async def test_update_settings_sets_retention_period(session, user_id) -> None:
    from waggle.services import settings_service

    await settings_service.update_settings(session, user_id, retention_completed_cards_days=180)
    row = await settings_service.get_settings_row(session, user_id)

    assert row.retention_completed_cards_days == 180


async def test_retention_hint_key_is_known(session, user_id) -> None:
    from waggle.services import settings_service

    row = await settings_service.mark_hint_seen(session, user_id, "hint.retention.v1")

    assert "hint.retention.v1" in row.hints_seen


async def test_new_settings_row_has_shortcuts_enabled(session, user_id) -> None:
    row = await settings_service.get_settings_row(session, user_id)

    assert row.shortcuts_enabled is True


async def test_update_settings_can_disable_shortcuts(session, user_id) -> None:
    await settings_service.update_settings(session, user_id, shortcuts_enabled=False)
    row = await settings_service.get_settings_row(session, user_id)

    assert row.shortcuts_enabled is False


async def test_update_settings_leaves_shortcuts_untouched_when_not_passed(session, user_id) -> None:
    await settings_service.update_settings(session, user_id, shortcuts_enabled=False)
    await settings_service.update_settings(session, user_id, theme="dark")
    row = await settings_service.get_settings_row(session, user_id)

    assert row.shortcuts_enabled is False


async def test_group_unread_by_team_defaults_off_and_can_be_switched_on(session, user_id) -> None:
    assert (await settings_service.get_settings_row(session, user_id)).group_unread_by_team is False

    await settings_service.update_settings(session, user_id, group_unread_by_team=True)
    await settings_service.update_settings(session, user_id, theme="dark")

    assert (await settings_service.get_settings_row(session, user_id)).group_unread_by_team is True


async def test_spellcheck_enabled_defaults_on_and_can_be_switched_off(session, user_id) -> None:
    assert (await settings_service.get_settings_row(session, user_id)).spellcheck_enabled is True

    await settings_service.update_settings(session, user_id, spellcheck_enabled=False)
    await settings_service.update_settings(session, user_id, theme="dark")

    assert (await settings_service.get_settings_row(session, user_id)).spellcheck_enabled is False


async def _until_waiting_on_lock(pid: int) -> None:
    async with get_session_factory()() as watcher:
        for _ in range(500):
            wait = (
                await watcher.execute(
                    text("SELECT wait_event_type FROM pg_stat_activity WHERE pid = :pid"),
                    {"pid": pid},
                )
            ).scalar_one()
            if wait == "Lock":
                return
            await asyncio.sleep(0.01)
    raise AssertionError(f"backend {pid} never blocked on a lock")


async def test_concurrent_creators_both_get_the_one_row(session, user_id) -> None:
    """Two syncs of one user's accounts create the row at the same time."""
    await session.commit()
    factory = get_session_factory()
    async with factory() as first, factory() as second:
        second_pid = (await second.execute(text("SELECT pg_backend_pid()"))).scalar_one()
        await settings_service.get_settings_row(first, user_id)
        racer = asyncio.create_task(settings_service.get_settings_row(second, user_id))
        await _until_waiting_on_lock(second_pid)
        await first.commit()
        row = await racer
        await second.commit()

    assert row.user_id == user_id
    count = (
        await session.execute(
            select(func.count()).select_from(SettingsRow).where(SettingsRow.user_id == user_id)
        )
    ).scalar_one()
    assert count == 1


async def test_created_row_carries_the_same_defaults_as_an_orm_insert(session, user_id) -> None:
    reference_user = User(oidc_sub="settings-defaults-reference", email="ref@example.com")
    session.add(reference_user)
    await session.flush()
    reference = SettingsRow(user_id=reference_user.id)
    session.add(reference)
    await session.flush()

    created = await settings_service.get_settings_row(session, user_id)
    await session.refresh(reference)
    await session.refresh(created)

    columns = [a.key for a in inspect(SettingsRow).column_attrs if a.key != "user_id"]
    assert {c: getattr(created, c) for c in columns if c != "updated_at"} == {
        c: getattr(reference, c) for c in columns if c != "updated_at"
    }
    assert created.updated_at is not None
    assert created.sync_interval_seconds == 300
    assert created.hints_seen == []
