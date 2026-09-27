"""Integration tests for settings endpoints."""


async def test_get_settings_returns_defaults(logged_in_client) -> None:
    r = await logged_in_client.get("/api/settings")
    assert r.status_code == 200
    body = r.json()
    assert body["sync_interval_seconds"] == 300
    assert body["theme"] == "system"


async def test_get_settings_returns_open_links_default_false(logged_in_client) -> None:
    r = await logged_in_client.get("/api/settings")
    assert r.status_code == 200
    assert r.json()["open_links_in_desktop_app"] is False


async def test_put_settings_toggles_open_links(logged_in_client) -> None:
    r = await logged_in_client.put("/api/settings", json={"open_links_in_desktop_app": True})
    assert r.status_code == 200
    assert r.json()["open_links_in_desktop_app"] is True
    # Verify it persists on subsequent GET.
    r2 = await logged_in_client.get("/api/settings")
    assert r2.status_code == 200
    assert r2.json()["open_links_in_desktop_app"] is True


async def test_put_settings_open_links_independent_of_theme(logged_in_client) -> None:
    # Patch only the theme; open_links_in_desktop_app must remain False.
    r = await logged_in_client.put("/api/settings", json={"theme": "dark"})
    assert r.status_code == 200
    assert r.json()["theme"] == "dark"
    assert r.json()["open_links_in_desktop_app"] is False


async def test_put_settings_updates_theme(logged_in_client) -> None:
    r = await logged_in_client.put("/api/settings", json={"theme": "dark"})
    assert r.status_code == 200
    assert r.json()["theme"] == "dark"


async def test_put_settings_rejects_low_interval(logged_in_client) -> None:
    r = await logged_in_client.put("/api/settings", json={"sync_interval_seconds": 10})
    assert r.status_code == 422


async def test_put_settings_rejects_high_interval(logged_in_client) -> None:
    r = await logged_in_client.put("/api/settings", json={"sync_interval_seconds": 99999})
    assert r.status_code == 422


async def test_put_settings_accepts_valid_interval(logged_in_client) -> None:
    r = await logged_in_client.put("/api/settings", json={"sync_interval_seconds": 600})
    assert r.status_code == 200
    assert r.json()["sync_interval_seconds"] == 600


async def test_put_settings_switches_retention_off(logged_in_client) -> None:
    r = await logged_in_client.put("/api/settings", json={"retention_completed_cards_days": None})

    assert r.status_code == 200
    assert r.json()["retention_completed_cards_days"] is None
    # The other category must not be dragged along.
    assert r.json()["retention_finished_posts_days"] == 90


async def test_put_settings_switches_finished_posts_retention_off(logged_in_client) -> None:
    r = await logged_in_client.put("/api/settings", json={"retention_finished_posts_days": None})

    assert r.status_code == 200
    assert r.json()["retention_finished_posts_days"] is None
    # The other category must not be dragged along.
    assert r.json()["retention_completed_cards_days"] == 90


async def test_put_settings_rejects_a_period_outside_the_fixed_set(
    logged_in_client,
) -> None:
    r = await logged_in_client.put("/api/settings", json={"retention_completed_cards_days": 45})

    assert r.status_code == 422


async def test_put_settings_theme_only_leaves_retention_alone(logged_in_client) -> None:
    await logged_in_client.put("/api/settings", json={"theme": "dark"})

    r = await logged_in_client.get("/api/settings")

    assert r.json()["retention_finished_posts_days"] == 90
    assert r.json()["retention_completed_cards_days"] == 90


async def test_put_settings_rejects_unknown_theme_with_422(logged_in_client) -> None:
    """Theme is a StrEnum; an unlisted value must be a 422, not a 500 from
    the model's own CHECK-backed enum column."""
    r = await logged_in_client.put("/api/settings", json={"theme": "solarized"})
    assert r.status_code == 422


async def test_last_seen_release_defaults_to_null(logged_in_client) -> None:
    r = await logged_in_client.get("/api/settings")
    assert r.status_code == 200
    assert r.json()["last_seen_release"] is None


async def test_put_settings_stores_last_seen_release(logged_in_client) -> None:
    r = await logged_in_client.put("/api/settings", json={"last_seen_release": "2026.8.11"})
    assert r.status_code == 200
    assert r.json()["last_seen_release"] == "2026.8.11"
    r2 = await logged_in_client.get("/api/settings")
    assert r2.json()["last_seen_release"] == "2026.8.11"


async def test_put_settings_stores_a_later_release_on_the_same_day(logged_in_client) -> None:
    r = await logged_in_client.put("/api/settings", json={"last_seen_release": "2026.9.27.1"})
    assert r.status_code == 200
    assert r.json()["last_seen_release"] == "2026.9.27.1"


async def test_put_settings_refuses_a_non_calver_release(logged_in_client) -> None:
    r = await logged_in_client.put("/api/settings", json={"last_seen_release": "v2026.8.11"})
    assert r.status_code == 422
