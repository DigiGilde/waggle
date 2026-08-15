"""Tests for import_service.compute_diff (phase 1: validation + diff)."""

import json
import uuid
from datetime import UTC, datetime

import pytest

from waggle.api import problems
from waggle.models import Card, SettingsRow, User
from waggle.models.base import utcnow
from waggle.schemas.portable_data import (
    BundleData,
    CardRecord,
    PlainBundle,
    SettingsRecord,
)
from waggle.services.crypto_bundle import (
    encrypt_bundle_payload,
    generate_recovery_key,
)
from waggle.services.import_service import (
    compute_diff,
    decrypt_bundle,
    parse_import_request,
)

_diff_user_counter = 0


async def _seed_user_and_settings(session) -> User:
    """Create a synthetic User + SettingsRow for tests that need a settings row."""
    global _diff_user_counter
    _diff_user_counter += 1
    user = User(
        oidc_sub=f"diff-test-sub-{_diff_user_counter}",
        email=f"diff{_diff_user_counter}@test.local",
        terms_accepted_at=utcnow(),
        terms_version=1,
    )
    session.add(user)
    await session.flush()
    session.add(SettingsRow(user_id=user.id))
    await session.flush()
    return user


def _make_plain_bundle(cards: list[dict] | None = None) -> PlainBundle:
    return PlainBundle(
        format_version=1,
        exported_at=datetime.now(UTC),
        data=BundleData(
            cards=[CardRecord.model_validate(c) for c in (cards or [])],
            settings=SettingsRecord(
                sync_interval_seconds=300,
                theme="system",
                open_links_in_desktop_app=False,
            ),
        ),
    )


def _card_dict(**overrides):
    base = {
        "id": str(uuid.uuid4()),
        "source": "mattermost",
        "source_id": "post-1",
        "track": "inbox",
        "position": 100,
        "source_data": {},
        "notes": "",
        "created_at": datetime.now(UTC),
        "updated_at": datetime.now(UTC),
    }
    base.update(overrides)
    return base


def test_parse_import_request_with_plain_body() -> None:
    body = {
        "mode": "merge",
        "bundle": json.loads(_make_plain_bundle().model_dump_json()),
    }
    parsed = parse_import_request(json.dumps(body).encode())
    assert parsed.mode == "merge"
    assert isinstance(parsed.bundle, PlainBundle)


def test_parse_import_request_rejects_unsupported_format_version() -> None:
    body = {
        "mode": "merge",
        "bundle": {
            "format_version": 99,
            "exported_at": datetime.now(UTC).isoformat(),
            "data": {
                "cards": [],
                "settings": {
                    "sync_interval_seconds": 300,
                    "theme": "system",
                    "open_links_in_desktop_app": False,
                },
            },
        },
    }
    with pytest.raises(problems.Problem) as exc:
        parse_import_request(json.dumps(body).encode())
    assert exc.value.type.endswith("/validation-error") or exc.value.type.endswith(
        "/unsupported-format-version"
    )


def test_decrypt_bundle_with_correct_key_roundtrip() -> None:
    plain = _make_plain_bundle()
    plain_json = plain.model_dump_json(exclude={"encrypted"}).encode()
    key = generate_recovery_key()
    ciphertext_b64, nonce_b64 = encrypt_bundle_payload(plain_json, key)

    from waggle.schemas.portable_data import EncryptedBundle

    encrypted = EncryptedBundle(
        format_version=1,
        encrypted=True,
        cipher="aes-256-gcm",
        nonce=nonce_b64,
        ciphertext=ciphertext_b64,
    )

    decrypted = decrypt_bundle(encrypted, recovery_key=key)
    assert isinstance(decrypted, PlainBundle)
    assert decrypted.format_version == 1


def test_decrypt_bundle_without_key_raises_problem() -> None:
    from waggle.schemas.portable_data import EncryptedBundle

    encrypted = EncryptedBundle(
        format_version=1,
        encrypted=True,
        cipher="aes-256-gcm",
        nonce="AAAAAAAAAAAAAAAA",
        ciphertext="any",
    )
    with pytest.raises(problems.Problem) as exc:
        decrypt_bundle(encrypted, recovery_key=None)
    assert exc.value.type.endswith("/recovery-key-required")


def test_decrypt_bundle_with_wrong_key_raises_decryption_failed() -> None:
    plain = _make_plain_bundle()
    plain_json = plain.model_dump_json(exclude={"encrypted"}).encode()
    real_key = generate_recovery_key()
    ciphertext_b64, nonce_b64 = encrypt_bundle_payload(plain_json, real_key)

    from waggle.schemas.portable_data import EncryptedBundle

    encrypted = EncryptedBundle(
        format_version=1,
        encrypted=True,
        cipher="aes-256-gcm",
        nonce=nonce_b64,
        ciphertext=ciphertext_b64,
    )

    other_key = generate_recovery_key()
    with pytest.raises(problems.Problem) as exc:
        decrypt_bundle(encrypted, recovery_key=other_key)
    assert exc.value.type.endswith("/decryption-failed")


def test_decrypt_bundle_strips_whitespace_in_recovery_key() -> None:
    plain = _make_plain_bundle()
    plain_json = plain.model_dump_json(exclude={"encrypted"}).encode()
    key = generate_recovery_key()
    ciphertext_b64, nonce_b64 = encrypt_bundle_payload(plain_json, key)

    from waggle.schemas.portable_data import EncryptedBundle

    encrypted = EncryptedBundle(
        format_version=1,
        encrypted=True,
        cipher="aes-256-gcm",
        nonce=nonce_b64,
        ciphertext=ciphertext_b64,
    )

    # Whitespace, newlines around the key should not break decryption.
    padded_key = f"  \n{key}\n  "
    decrypted = decrypt_bundle(encrypted, recovery_key=padded_key)
    assert isinstance(decrypted, PlainBundle)


async def test_compute_diff_empty_db_merge_counts_new_cards(session) -> None:
    user = await _seed_user_and_settings(session)
    await session.commit()

    bundle = _make_plain_bundle(
        cards=[
            _card_dict(source_id="post-1"),
            _card_dict(id=str(uuid.uuid4()), source_id="post-2"),
        ]
    )

    diff = await compute_diff(session, bundle, user_id=user.id, mode="merge", apply_settings=[])
    assert diff.cards.added == 2
    assert diff.cards.skipped_existing == 0
    assert diff.replaced_existing is None


async def test_compute_diff_merge_skips_existing_source_id(session) -> None:
    user = await _seed_user_and_settings(session)
    now = datetime.now(UTC)
    session.add(
        Card(
            user_id=user.id,
            source="mattermost",
            source_id="post-1",
            track="inbox",
            completed_at=now,
            position=100,
            created_at=now,
            updated_at=now,
        )
    )
    await session.commit()

    bundle = _make_plain_bundle(
        cards=[
            _card_dict(source_id="post-1"),
            _card_dict(id=str(uuid.uuid4()), source_id="post-2"),
        ]
    )

    diff = await compute_diff(session, bundle, user_id=user.id, mode="merge", apply_settings=[])
    assert diff.cards.added == 1
    assert diff.cards.skipped_existing == 1


async def test_compute_diff_replace_counts_replaced_existing(session) -> None:
    user = await _seed_user_and_settings(session)
    now = datetime.now(UTC)
    for i in range(3):
        session.add(
            Card(
                user_id=user.id,
                source="mattermost",
                source_id=f"old-{i}",
                track="inbox",
                completed_at=now,
                position=100 + i,
                created_at=now,
                updated_at=now,
            )
        )
    await session.commit()

    bundle = _make_plain_bundle(cards=[_card_dict(source_id="post-new")])
    diff = await compute_diff(session, bundle, user_id=user.id, mode="replace", apply_settings=[])
    assert diff.cards.added == 1
    assert diff.cards.skipped_existing == 0
    assert diff.replaced_existing.cards == 3


async def test_compute_diff_settings_diff_lists_differing_keys(session) -> None:
    from sqlalchemy import select as sa_select

    user = await _seed_user_and_settings(session)
    # Override the default settings values created by helper.
    settings = (
        await session.execute(sa_select(SettingsRow).where(SettingsRow.user_id == user.id))
    ).scalar_one()
    settings.theme = "system"
    settings.sync_interval_seconds = 300
    await session.commit()

    bundle = _make_plain_bundle()
    bundle.data.settings = SettingsRecord(
        sync_interval_seconds=600,  # differs
        theme="dark",  # differs
        open_links_in_desktop_app=False,  # same as default
    )

    diff = await compute_diff(session, bundle, user_id=user.id, mode="merge", apply_settings=[])
    keys = {entry.key for entry in diff.settings_diff}
    assert keys == {"theme", "sync_interval_seconds"}


async def test_compute_diff_settings_applied_reflects_request(session) -> None:
    user = await _seed_user_and_settings(session)
    await session.commit()

    bundle = _make_plain_bundle()
    bundle.data.settings = SettingsRecord(
        sync_interval_seconds=600,
        theme="dark",
        open_links_in_desktop_app=False,
    )

    diff = await compute_diff(
        session, bundle, user_id=user.id, mode="merge", apply_settings=["theme"]
    )
    assert diff.settings_applied == ["theme"]


def test_validation_detail_names_paths_and_truncates_after_five():
    from pydantic import BaseModel, ValidationError

    from waggle.services.import_service import _validation_detail

    class Wide(BaseModel):
        a: int
        b: int
        c: int
        d: int
        e: int
        f: int
        g: int

    detail = ""
    try:
        Wide.model_validate({"a": "GEHEIM-WAARDE"})
    except ValidationError as exc:
        detail = _validation_detail(exc)
    assert detail.startswith("Ongeldige velden: ")
    assert detail.endswith("...")
    # Five paths plus the ellipsis marker; never the submitted value.
    assert detail.count(",") == 5
    assert "GEHEIM-WAARDE" not in detail
