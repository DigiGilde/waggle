"""Integration tests for hints_seen in settings."""


async def test_new_settings_row_defaults_hints_seen_empty(logged_in_client) -> None:
    r = await logged_in_client.get("/api/settings")
    assert r.status_code == 200
    assert r.json()["hints_seen"] == []


async def test_mark_hint_seen_endpoint_records_key(logged_in_client) -> None:
    r = await logged_in_client.post("/api/settings/hints-seen", json={"key": "hint.token.v1"})
    assert r.status_code == 200
    assert "hint.token.v1" in r.json()["hints_seen"]
    # Persisted: a fresh GET still shows it.
    r2 = await logged_in_client.get("/api/settings")
    assert "hint.token.v1" in r2.json()["hints_seen"]


async def test_mark_hint_seen_endpoint_rejects_unknown_key(logged_in_client) -> None:
    r = await logged_in_client.post("/api/settings/hints-seen", json={"key": "hint.bogus.v9"})
    assert r.status_code == 422


async def test_mark_hint_seen_endpoint_requires_auth(client) -> None:
    r = await client.post("/api/settings/hints-seen", json={"key": "hint.token.v1"})
    assert r.status_code == 401


async def test_reset_hints_endpoint_clears_seen(logged_in_client) -> None:
    await logged_in_client.post("/api/settings/hints-seen", json={"key": "hint.token.v1"})
    r = await logged_in_client.post("/api/settings/hints-reset")
    assert r.status_code == 200
    assert r.json()["hints_seen"] == []
    # Persisted: a fresh GET still shows the cleared list.
    r2 = await logged_in_client.get("/api/settings")
    assert r2.json()["hints_seen"] == []


async def test_reset_hints_endpoint_requires_auth(client) -> None:
    r = await client.post("/api/settings/hints-reset")
    assert r.status_code == 401


async def test_put_settings_with_retention_marks_the_intro_hint_seen(logged_in_client) -> None:
    """Picking a period answers the intro banner - including "Niet opruimen",
    which would otherwise leave both fields null and bring the banner back."""
    r = await logged_in_client.put(
        "/api/settings",
        json={"retention_finished_posts_days": None, "retention_completed_cards_days": None},
    )
    assert r.status_code == 200
    assert "hint.retention.v1" in r.json()["hints_seen"]
    r2 = await logged_in_client.get("/api/settings")
    assert "hint.retention.v1" in r2.json()["hints_seen"]


async def test_put_settings_with_one_retention_field_marks_the_intro_hint_seen(
    logged_in_client,
) -> None:
    r = await logged_in_client.put("/api/settings", json={"retention_completed_cards_days": 30})
    assert r.status_code == 200
    assert "hint.retention.v1" in r.json()["hints_seen"]


async def test_put_settings_without_retention_leaves_the_intro_hint_unseen(
    logged_in_client,
) -> None:
    r = await logged_in_client.put("/api/settings", json={"theme": "dark"})
    assert r.status_code == 200
    assert r.json()["hints_seen"] == []
