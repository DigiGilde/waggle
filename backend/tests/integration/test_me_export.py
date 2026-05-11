"""Integration tests for POST /api/me/export."""

import base64
import json
from datetime import UTC, datetime

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from sqlalchemy import select

from waggle.models import AuditEvent, Card, SettingsRow


async def _seed_minimal_state(session, user_id: str) -> None:
    if (
        await session.execute(select(SettingsRow).where(SettingsRow.user_id == user_id))
    ).scalar_one_or_none() is None:
        session.add(SettingsRow(user_id=user_id))
    now = datetime.now(UTC)
    session.add(
        Card(
            user_id=user_id,
            source="mattermost",
            source_id="post-1",
            track="inbox",
            started_at=now,
            position=100,
            source_data={"channel_id": "ch1"},
            created_at=now,
            updated_at=now,
            notes="some note",
        )
    )
    await session.commit()


async def test_export_unauthenticated_returns_401_problem_json(client, session, user_id) -> None:
    await _seed_minimal_state(session, user_id)
    r = await client.post("/api/me/export", json={"encrypt": False})
    assert r.status_code == 401
    assert r.headers["content-type"].startswith("application/problem+json")
    body = r.json()
    assert body["type"].endswith("/authentication-required")


async def test_export_plain_returns_bundle_with_filename(
    logged_in_client, session, user_id
) -> None:
    await _seed_minimal_state(session, user_id)
    r = await logged_in_client.post("/api/me/export", json={"encrypt": False})
    assert r.status_code == 200, r.text
    body = r.json()
    assert "filename" in body
    assert body["filename"].startswith("waggle-export-")
    assert body["filename"].endswith(".json")
    assert "bundle" in body
    assert body["bundle"]["format_version"] == 1
    # Plain bundle: encrypted field is false or absent (we strip discriminator).
    assert body["bundle"].get("encrypted", False) is False
    assert len(body["bundle"]["data"]["cards"]) == 1
    assert body["recovery_key"] is None


async def test_export_plain_sets_no_store_cache_control(logged_in_client, session, user_id) -> None:
    await _seed_minimal_state(session, user_id)
    r = await logged_in_client.post("/api/me/export", json={"encrypt": False})
    assert r.headers.get("cache-control") == "no-store"


async def test_export_encrypted_returns_recovery_key_and_decrypts(
    logged_in_client, session, user_id
) -> None:
    await _seed_minimal_state(session, user_id)
    r = await logged_in_client.post("/api/me/export", json={"encrypt": True})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["recovery_key"] is not None
    # 32 random bytes -> 44-char URL-safe base64 (256 bits entropy)
    assert len(body["recovery_key"]) == 44
    assert body["bundle"]["encrypted"] is True
    assert body["bundle"]["cipher"] == "aes-256-gcm"
    assert "nonce" in body["bundle"]
    assert "ciphertext" in body["bundle"]

    # Decrypt with returned key and nonce, verify plain bundle structure.
    key = base64.urlsafe_b64decode(body["recovery_key"].encode("ascii"))
    nonce = base64.urlsafe_b64decode(body["bundle"]["nonce"].encode("ascii"))
    ct_with_tag = base64.urlsafe_b64decode(body["bundle"]["ciphertext"].encode("ascii"))
    plain = AESGCM(key).decrypt(nonce, ct_with_tag, associated_data=None)
    parsed = json.loads(plain)
    assert parsed["format_version"] == 1
    assert "exported_at" in parsed
    assert "data" in parsed
    assert len(parsed["data"]["cards"]) == 1


async def test_export_writes_audit_event_with_encrypted_flag(
    logged_in_client, session, user_id
) -> None:
    await _seed_minimal_state(session, user_id)
    await logged_in_client.post("/api/me/export", json={"encrypt": True})

    events = (await session.execute(select(AuditEvent))).scalars().all()
    assert len(events) == 1
    assert events[0].event_type == "data_export"
    assert events[0].detail_json == {"encrypted": True}


async def test_export_audit_does_not_contain_recovery_key(
    logged_in_client, session, user_id
) -> None:
    await _seed_minimal_state(session, user_id)
    r = await logged_in_client.post("/api/me/export", json={"encrypt": True})
    key = r.json()["recovery_key"]

    events = (await session.execute(select(AuditEvent))).scalars().all()
    detail_str = json.dumps(events[0].detail_json)
    assert key not in detail_str
    assert "recovery_key" not in events[0].detail_json
    assert "key" not in events[0].detail_json


async def test_export_filename_uses_iso_date_format(logged_in_client, session, user_id) -> None:
    await _seed_minimal_state(session, user_id)
    r = await logged_in_client.post("/api/me/export", json={"encrypt": False})
    filename = r.json()["filename"]
    # waggle-export-YYYY-MM-DD.json
    assert len(filename) == len("waggle-export-2026-04-27.json")


async def test_export_encrypt_field_optional_defaults_false(
    logged_in_client, session, user_id
) -> None:
    await _seed_minimal_state(session, user_id)
    r = await logged_in_client.post("/api/me/export", json={})
    assert r.status_code == 200
    body = r.json()
    assert body["recovery_key"] is None
