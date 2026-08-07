"""Integration tests for POST /api/me/import (dry-run and real-run)."""

import json
import uuid
from datetime import UTC, datetime

from sqlalchemy import select

from waggle.models import AuditEvent, Card, SettingsRow
from waggle.services.crypto_bundle import (
    encrypt_bundle_payload,
    generate_recovery_key,
)


def _card_dict(**overrides):
    base = {
        "id": str(uuid.uuid4()),
        "source": "mattermost",
        "source_id": "post-x",
        "track": "inbox",
        "position": 100,
        "source_data": {"channel_id": "ch1"},
        "notes": "",
        "created_at": datetime.now(UTC).isoformat(),
        "updated_at": datetime.now(UTC).isoformat(),
    }
    base.update(overrides)
    return base


def _bundle_dict(cards: list[dict] | None = None, theme: str = "dark"):
    return {
        "format_version": 1,
        "exported_at": datetime.now(UTC).isoformat(),
        "data": {
            "cards": cards or [],
            "settings": {
                "sync_interval_seconds": 600,
                "theme": theme,
                "open_links_in_desktop_app": False,
            },
        },
    }


async def _ensure_settings_row(session, user_id: str) -> str:
    if (await session.execute(select(SettingsRow))).scalar_one_or_none() is None:
        session.add(SettingsRow(user_id=user_id))
        await session.commit()
    return user_id


async def test_unauthenticated_returns_401_problem_json(client, session, user_id) -> None:
    await _ensure_settings_row(session, user_id)
    r = await client.post(
        "/api/me/import",
        json={
            "mode": "merge",
            "bundle": _bundle_dict(),
        },
    )
    assert r.status_code == 401
    assert r.headers["content-type"].startswith("application/problem+json")


async def test_dry_run_returns_diff_without_writes(logged_in_client, session, user_id) -> None:
    await _ensure_settings_row(session, user_id)
    r = await logged_in_client.post(
        "/api/me/import?dryRun=true",
        json={
            "mode": "merge",
            "bundle": _bundle_dict(cards=[_card_dict(source_id="post-1")]),
        },
    )
    assert r.status_code == 200
    body = r.json()
    assert body["dry_run"] is True
    assert body["cards"]["added"] == 1
    cards = (await session.execute(select(Card))).scalars().all()
    assert cards == []


async def test_real_run_merge_inserts_and_writes_audit(logged_in_client, session, user_id) -> None:
    await _ensure_settings_row(session, user_id)
    r = await logged_in_client.post(
        "/api/me/import",
        json={
            "mode": "merge",
            "bundle": _bundle_dict(
                cards=[
                    _card_dict(id=str(uuid.uuid4()), source_id="post-1"),
                    _card_dict(id=str(uuid.uuid4()), source_id="post-2"),
                ]
            ),
        },
    )
    assert r.status_code == 200, r.text
    cards = (await session.execute(select(Card))).scalars().all()
    assert len(cards) == 2
    audits = (await session.execute(select(AuditEvent))).scalars().all()
    assert len(audits) == 1
    assert audits[0].event_type == "data_import_merge"


async def test_real_run_replace_deletes_and_inserts(logged_in_client, session, user_id) -> None:
    await _ensure_settings_row(session, user_id)
    now = datetime.now(UTC)
    session.add(
        Card(
            user_id=user_id,
            source="mattermost",
            source_id="old",
            track="inbox",
            completed_at=now,
            position=100,
            created_at=now,
            updated_at=now,
        )
    )
    await session.commit()

    r = await logged_in_client.post(
        "/api/me/import",
        json={
            "mode": "replace",
            "bundle": _bundle_dict(cards=[_card_dict(source_id="new-1")]),
        },
    )
    assert r.status_code == 200
    body = r.json()
    assert body["replaced_existing"]["cards"] == 1
    cards = (await session.execute(select(Card))).scalars().all()
    assert len(cards) == 1
    assert cards[0].source_id == "new-1"


async def test_invalid_format_version_returns_problem_json(
    logged_in_client, session, user_id
) -> None:
    await _ensure_settings_row(session, user_id)
    bundle = _bundle_dict()
    bundle["format_version"] = 99
    r = await logged_in_client.post(
        "/api/me/import",
        json={"mode": "merge", "bundle": bundle},
    )
    assert r.status_code == 400
    assert r.headers["content-type"].startswith("application/problem+json")
    body = r.json()
    assert body["type"].endswith("/unsupported-format-version") or body["type"].endswith(
        "/validation-error"
    )


async def test_invalid_card_track_returns_400_not_500(logged_in_client, session, user_id) -> None:
    """CardTrack is a StrEnum now; an unlisted value must stay a 400 problem
    response (raised while parsing the bundle), not a 500."""
    await _ensure_settings_row(session, user_id)
    r = await logged_in_client.post(
        "/api/me/import",
        json={
            "mode": "merge",
            "bundle": _bundle_dict(cards=[_card_dict(track="archived")]),
        },
    )
    assert r.status_code == 400
    assert r.headers["content-type"].startswith("application/problem+json")


async def test_invalid_settings_theme_returns_400_not_500(
    logged_in_client, session, user_id
) -> None:
    await _ensure_settings_row(session, user_id)
    r = await logged_in_client.post(
        "/api/me/import",
        json={
            "mode": "merge",
            "bundle": _bundle_dict(theme="solarized"),
        },
    )
    assert r.status_code == 400
    assert r.headers["content-type"].startswith("application/problem+json")


async def test_extra_top_level_field_returns_400(logged_in_client, session, user_id) -> None:
    await _ensure_settings_row(session, user_id)
    bundle = _bundle_dict()
    bundle["unknown_field"] = "x"
    r = await logged_in_client.post(
        "/api/me/import",
        json={"mode": "merge", "bundle": bundle},
    )
    assert r.status_code in (400, 422)
    assert r.headers["content-type"].startswith("application/problem+json")


async def test_extra_field_in_card_record_is_silently_ignored(
    logged_in_client, session, user_id
) -> None:
    """Forward-compat: unknown fields in records are dropped, not rejected."""
    await _ensure_settings_row(session, user_id)
    card = _card_dict(future_field="ignored")
    r = await logged_in_client.post(
        "/api/me/import",
        json={"mode": "merge", "bundle": _bundle_dict(cards=[card])},
    )
    assert r.status_code == 200, r.text


async def test_encrypted_bundle_without_recovery_key_returns_400(
    logged_in_client, session, user_id
) -> None:
    await _ensure_settings_row(session, user_id)
    # Use a valid-looking nonce (16-char base64 for 12 bytes) but no recovery_key.
    r = await logged_in_client.post(
        "/api/me/import",
        json={
            "mode": "merge",
            "bundle": {
                "format_version": 1,
                "encrypted": True,
                "cipher": "aes-256-gcm",
                "nonce": "AAAAAAAAAAAAAAAA",
                "ciphertext": "x",
            },
        },
    )
    assert r.status_code == 400
    assert r.headers["content-type"].startswith("application/problem+json")
    assert r.json()["type"].endswith("/recovery-key-required")


async def test_encrypted_bundle_with_wrong_key_returns_decryption_failed(
    logged_in_client, session, user_id
) -> None:
    await _ensure_settings_row(session, user_id)
    real_key = generate_recovery_key()
    plain = json.dumps(_bundle_dict()).encode()
    ciphertext_b64, nonce_b64 = encrypt_bundle_payload(plain, real_key)

    other_key = generate_recovery_key()
    r = await logged_in_client.post(
        "/api/me/import",
        json={
            "mode": "merge",
            "bundle": {
                "format_version": 1,
                "encrypted": True,
                "cipher": "aes-256-gcm",
                "nonce": nonce_b64,
                "ciphertext": ciphertext_b64,
            },
            "recovery_key": other_key,
        },
    )
    assert r.status_code == 400
    assert r.json()["type"].endswith("/decryption-failed")


async def test_encrypted_roundtrip_with_correct_key(logged_in_client, session, user_id) -> None:
    """Encrypted bundle -> decrypted -> imported -> cards present."""
    await _ensure_settings_row(session, user_id)
    key = generate_recovery_key()
    plain = json.dumps(_bundle_dict(cards=[_card_dict(source_id="enc-1")])).encode()
    ciphertext_b64, nonce_b64 = encrypt_bundle_payload(plain, key)

    r = await logged_in_client.post(
        "/api/me/import",
        json={
            "mode": "merge",
            "bundle": {
                "format_version": 1,
                "encrypted": True,
                "cipher": "aes-256-gcm",
                "nonce": nonce_b64,
                "ciphertext": ciphertext_b64,
            },
            "recovery_key": key,
        },
    )
    assert r.status_code == 200, r.text
    cards = (await session.execute(select(Card))).scalars().all()
    assert len(cards) == 1
    assert cards[0].source_id == "enc-1"


async def test_recovery_key_with_whitespace_succeeds(logged_in_client, session, user_id) -> None:
    await _ensure_settings_row(session, user_id)
    key = generate_recovery_key()
    plain = json.dumps(_bundle_dict()).encode()
    ciphertext_b64, nonce_b64 = encrypt_bundle_payload(plain, key)
    padded = f"  \n{key}\n  "

    r = await logged_in_client.post(
        "/api/me/import",
        json={
            "mode": "merge",
            "bundle": {
                "format_version": 1,
                "encrypted": True,
                "cipher": "aes-256-gcm",
                "nonce": nonce_b64,
                "ciphertext": ciphertext_b64,
            },
            "recovery_key": padded,
        },
    )
    assert r.status_code == 200


async def test_payload_too_large_returns_413(logged_in_client, session, user_id) -> None:
    await _ensure_settings_row(session, user_id)
    # Send a manually-set Content-Length header that exceeds 50MB.
    r = await logged_in_client.post(
        "/api/me/import",
        headers={"Content-Length": str(51 * 1024 * 1024)},
        json={"mode": "merge", "bundle": _bundle_dict()},
    )
    assert r.status_code == 413
    assert r.headers["content-type"].startswith("application/problem+json")


async def test_dry_run_emits_no_audit_event(logged_in_client, session, user_id) -> None:
    await _ensure_settings_row(session, user_id)
    await logged_in_client.post(
        "/api/me/import?dryRun=true",
        json={
            "mode": "merge",
            "bundle": _bundle_dict(cards=[_card_dict(source_id="x")]),
        },
    )
    audits = (await session.execute(select(AuditEvent))).scalars().all()
    assert audits == []


async def test_audit_event_does_not_contain_card_content(
    logged_in_client, session, user_id
) -> None:
    await _ensure_settings_row(session, user_id)
    secret_note = "this is private"
    await logged_in_client.post(
        "/api/me/import",
        json={
            "mode": "merge",
            "bundle": _bundle_dict(cards=[_card_dict(source_id="x", notes=secret_note)]),
        },
    )
    audits = (await session.execute(select(AuditEvent))).scalars().all()
    audit_str = json.dumps(audits[0].detail_json)
    assert secret_note not in audit_str


async def test_real_run_persists_after_session_rollback(logged_in_client, session, user_id) -> None:
    """Regression: import handler must commit; otherwise FastAPI's session.close()
    rolls everything back even though the savepoint inside perform_import has
    released. The integration fixtures share the test session, so a rollback
    here mimics what session.close() does in production - if the handler
    didn't commit, the data was sitting in the surrounding transaction and
    gets wiped.
    """
    await _ensure_settings_row(session, user_id)
    r = await logged_in_client.post(
        "/api/me/import",
        json={
            "mode": "merge",
            "bundle": _bundle_dict(cards=[_card_dict(source_id="commit-check")]),
        },
    )
    assert r.status_code == 200, r.text

    # Drop the unfinished outer transaction; without an explicit commit in the
    # handler this would also drop the inserts that the savepoint released.
    await session.rollback()

    cards = (await session.execute(select(Card))).scalars().all()
    assert len(cards) == 1
    assert cards[0].source_id == "commit-check"
    audits = (await session.execute(select(AuditEvent))).scalars().all()
    assert len(audits) == 1


async def test_a_bundle_with_a_malformed_card_id_is_rejected_at_the_edge(
    logged_in_client, session, user_id
) -> None:
    """A non-UUID identifier must not reach the database as a bind parameter."""
    await _ensure_settings_row(session, user_id)
    r = await logged_in_client.post(
        "/api/me/import",
        json={
            "mode": "merge",
            "bundle": _bundle_dict(cards=[_card_dict(id="not-a-uuid", source_id="post-1")]),
        },
    )
    assert r.status_code == 400, r.text
    assert r.headers["content-type"].startswith("application/problem+json")
    assert (await session.execute(select(Card))).scalars().all() == []


async def test_a_bundle_with_a_naive_timestamp_is_rejected_at_the_edge(
    logged_in_client, session, user_id
) -> None:
    """An import bundle is a file a user supplies and may be hand-edited, and a
    bundle exported from a SQLite-era Waggle carries naive timestamps too.
    A naive timestamp there used to be read as UTC without anyone noticing."""
    await _ensure_settings_row(session, user_id)
    r = await logged_in_client.post(
        "/api/me/import",
        json={
            "mode": "merge",
            "bundle": _bundle_dict(
                cards=[_card_dict(source_id="post-1", created_at="2030-01-01T10:00:00")]
            ),
        },
    )
    assert r.status_code == 400, r.text
    assert r.headers["content-type"].startswith("application/problem+json")
    assert (await session.execute(select(Card))).scalars().all() == []


async def test_export_bundle_round_trips_back_through_the_import_endpoint(
    logged_in_client, session, user_id
) -> None:
    """Export emits Z-suffixed UTC and import demands an offset; this branch
    changed both sides. Only a real round trip proves the two still meet."""
    await _ensure_settings_row(session, user_id)
    now = datetime.now(UTC)
    session.add(
        Card(
            user_id=user_id,
            source="mattermost",
            source_id="round-trip",
            track="inbox",
            position=100,
            source_data={"channel_id": "ch1"},
            started_at=now,
            bubble_up_at=now,
            created_at=now,
            updated_at=now,
        )
    )
    await session.commit()

    exported = await logged_in_client.post("/api/me/export", json={"encrypt": False})
    assert exported.status_code == 200, exported.text
    bundle = exported.json()["bundle"]
    card_json = bundle["data"]["cards"][0]
    assert card_json["created_at"].endswith("Z"), card_json["created_at"]

    imported = await logged_in_client.post(
        "/api/me/import", json={"mode": "merge", "bundle": bundle}
    )
    assert imported.status_code == 200, imported.text
    assert imported.json()["dry_run"] is False
    assert (await session.execute(select(Card))).scalars().all() != []
