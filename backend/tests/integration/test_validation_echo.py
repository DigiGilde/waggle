"""Validation errors must not reflect the submitted value back.

Pydantic includes the offending input in every error dict ("input") and in
str(ValidationError) ("input_value=..."). On the import route the body is a
full export bundle, so an echo would reflect card content.
"""

import uuid

MARKER = "GEHEIM-MARKER-8842"


async def test_422_does_not_echo_submitted_value(logged_in_client) -> None:
    r = await logged_in_client.patch(f"/api/cards/{uuid.uuid4()}", json={"track": MARKER})
    assert r.status_code == 422
    assert MARKER not in r.text
    # The useful part of the error survives the scrub.
    assert "track" in r.text


async def test_me_422_does_not_echo_submitted_value(logged_in_client) -> None:
    r = await logged_in_client.post(f"/api/me/import?dryRun={MARKER}", json={})
    assert r.status_code == 422
    assert MARKER not in r.text


async def test_import_validation_detail_carries_no_content(logged_in_client) -> None:
    body = {"format_version": 1, "cards": [{"bogus": MARKER}]}
    r = await logged_in_client.post("/api/me/import", json=body)
    assert r.status_code == 400
    assert MARKER not in r.text
