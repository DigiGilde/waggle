"""Extra integration tests for settings to cover the return-statement
branches that aren't reached by the existing happy-path-only suite.

Existing tests cover GET defaults and various PUT shapes, but the line
coverage tool reports lines 23 (return SettingsRead in read_settings) and
44 (return SettingsRead in update_settings) as missed. These tests
explicitly assert the SettingsRead return shape so coverage hits them.
"""

from __future__ import annotations


async def test_read_settings_returns_settings_read_shape(logged_in_client) -> None:
    r = await logged_in_client.get("/api/settings")
    assert r.status_code == 200
    body = r.json()
    # Exactly the SettingsRead schema fields - no extras.
    assert set(body.keys()) == {
        "sync_interval_seconds",
        "theme",
        "open_links_in_desktop_app",
        "shortcuts_enabled",
        "group_unread_by_team",
        "spellcheck_enabled",
        "hints_seen",
        "last_seen_release",
        "retention_finished_posts_days",
        "retention_completed_cards_days",
    }
    assert isinstance(body["sync_interval_seconds"], int)
    assert body["theme"] in {"system", "light", "dark"}
    assert isinstance(body["open_links_in_desktop_app"], bool)
    assert isinstance(body["hints_seen"], list)


async def test_update_settings_returns_settings_read_shape(logged_in_client) -> None:
    r = await logged_in_client.put(
        "/api/settings",
        json={
            "sync_interval_seconds": 900,
            "theme": "light",
            "open_links_in_desktop_app": True,
        },
    )
    assert r.status_code == 200
    body = r.json()
    assert set(body.keys()) == {
        "sync_interval_seconds",
        "theme",
        "open_links_in_desktop_app",
        "shortcuts_enabled",
        "group_unread_by_team",
        "spellcheck_enabled",
        "hints_seen",
        "last_seen_release",
        "retention_finished_posts_days",
        "retention_completed_cards_days",
    }
    assert body["sync_interval_seconds"] == 900
    assert body["theme"] == "light"
    assert body["open_links_in_desktop_app"] is True
    assert isinstance(body["hints_seen"], list)


async def test_update_settings_with_empty_body_returns_current_state(logged_in_client) -> None:
    """Empty PUT payload must keep all fields at their current values."""
    r = await logged_in_client.put("/api/settings", json={})
    assert r.status_code == 200
    body = r.json()
    # Defaults: sync=300, theme=system, open_links=False (matches existing tests).
    assert body["sync_interval_seconds"] == 300
    assert body["theme"] == "system"
    assert body["open_links_in_desktop_app"] is False


async def test_settings_endpoints_require_auth(client) -> None:
    r1 = await client.get("/api/settings")
    assert r1.status_code == 401
    r2 = await client.put("/api/settings", json={"theme": "dark"})
    assert r2.status_code == 401


async def test_group_unread_by_team_defaults_off_and_persists(logged_in_client) -> None:
    r = await logged_in_client.get("/api/settings")
    assert r.json()["group_unread_by_team"] is False

    r = await logged_in_client.put("/api/settings", json={"group_unread_by_team": True})
    assert r.json()["group_unread_by_team"] is True

    r = await logged_in_client.put("/api/settings", json={"theme": "dark"})
    assert r.json()["group_unread_by_team"] is True
    r = await logged_in_client.get("/api/settings")
    assert r.json()["group_unread_by_team"] is True


async def test_spellcheck_enabled_defaults_on_and_persists_off(logged_in_client) -> None:
    r = await logged_in_client.get("/api/settings")
    assert r.json()["spellcheck_enabled"] is True

    r = await logged_in_client.put("/api/settings", json={"spellcheck_enabled": False})
    assert r.json()["spellcheck_enabled"] is False

    r = await logged_in_client.put("/api/settings", json={"theme": "dark"})
    assert r.json()["spellcheck_enabled"] is False
