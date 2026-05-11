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
