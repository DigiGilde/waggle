"""Cross-server encrypted-bundle roundtrip - the recovery-key canary.

Builds and encrypts a bundle on a 'server A' fixture (one secret_key),
then decrypts and imports it on a 'server B' fixture (different secret_key).
Proves there is no server-secret binding in the bundle encryption.
"""

import base64
import json
import secrets
import uuid
from datetime import UTC, datetime

from sqlalchemy import select

from waggle.models import Card, SettingsRow
from waggle.services.crypto_bundle import (
    encrypt_bundle_payload,
    generate_recovery_key,
)


async def test_encrypted_bundle_imports_on_different_secret_key_server(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    if (await session.execute(select(SettingsRow))).scalar_one_or_none() is None:
        session.add(SettingsRow(user_id=user_id))
        await session.commit()

    # Server A: build bundle and encrypt with a fresh recovery key.
    bundle_dict = {
        "format_version": 1,
        "exported_at": datetime.now(UTC).isoformat(),
        "data": {
            "cards": [
                {
                    "id": str(uuid.uuid4()),
                    "source": "mattermost",
                    "source_id": "post-cross-1",
                    "track": "inbox",
                    "started_at": datetime.now(UTC).isoformat(),
                    "position": 100,
                    "source_data": {"channel_id": "ch1"},
                    "notes": "test note",
                    "created_at": datetime.now(UTC).isoformat(),
                    "updated_at": datetime.now(UTC).isoformat(),
                }
            ],
            "settings": {
                "sync_interval_seconds": 300,
                "theme": "dark",
                "open_links_in_desktop_app": False,
            },
        },
    }
    plain_json = json.dumps(bundle_dict).encode()
    recovery_key = generate_recovery_key()
    ciphertext_b64, nonce_b64 = encrypt_bundle_payload(plain_json, recovery_key)

    # Server B: simulate a different WAGGLE_SECRET_KEY by changing env.
    new_secret = base64.urlsafe_b64encode(secrets.token_bytes(32)).decode().rstrip("=")
    monkeypatch.setenv("WAGGLE_SECRET_KEY", new_secret)

    # Import on server B with the recovery key.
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
            "recovery_key": recovery_key,
        },
    )
    assert r.status_code == 200, r.text

    cards = (await session.execute(select(Card))).scalars().all()
    assert len(cards) == 1
    assert cards[0].source_id == "post-cross-1"
    assert cards[0].notes == "test note"
