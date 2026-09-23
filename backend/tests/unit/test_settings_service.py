"""Unit tests for settings_service defaults."""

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
