"""Tests covering smaller modules to reach 100% line/branch coverage:

- waggle.admin_cli.generate_secrets (CLI smoke)
- waggle.config: OIDC issuer derivation from oidc_url + oidc_realm
- waggle.security.validate_base_url_safe: public-host success path
- waggle.services.crypto_bundle: short-key ValueError on encrypt + decrypt
- waggle.services.settings_service: update branches (each field independently)
- waggle.services.account_service: every helper + sync-state functions
- waggle.services.import_service: decryption_failed + decrypted_payload_invalid +
  merge-mode settings keys
- waggle.schemas.portable_data._coerce_bundle: non-dict + missing-encrypted
"""

from __future__ import annotations

import uuid
from datetime import UTC, timedelta
from unittest.mock import patch

import pytest
from typer.testing import CliRunner

from waggle.admin_cli import app as admin_app
from waggle.config import Settings
from waggle.models import User
from waggle.models.base import utcnow
from waggle.schemas.portable_data import _coerce_bundle
from waggle.security import validate_base_url_safe
from waggle.services import account_service, crypto_bundle, settings_service

# ---------------------------------------------------------------------------
# admin_cli
# ---------------------------------------------------------------------------


def test_generate_secrets_emits_waggle_secret_key_line() -> None:
    """generate-secrets sub-command emits WAGGLE_SECRET_KEY=<base64url>."""
    runner = CliRunner()
    result = runner.invoke(admin_app, ["generate-secrets"])
    assert result.exit_code == 0
    assert result.stdout.startswith("WAGGLE_SECRET_KEY=")
    body = result.stdout.strip().split("=", 1)[1]
    assert len(body) >= 32
    assert "+" not in body
    assert "/" not in body


# ---------------------------------------------------------------------------
# config: OIDC issuer derivation
# ---------------------------------------------------------------------------


def test_oidc_issuer_derived_from_url_and_realm(monkeypatch) -> None:
    """When oidc_issuer is empty but oidc_url + oidc_realm are set, derive it."""
    monkeypatch.setenv("WAGGLE_OIDC_ISSUER", "")
    monkeypatch.setenv("WAGGLE_OIDC_URL", "https://kc.example.com/")
    monkeypatch.setenv("WAGGLE_OIDC_REALM", "waggle")
    s = Settings()  # type: ignore[call-arg]
    assert s.oidc_issuer == "https://kc.example.com/realms/waggle"


def test_oidc_issuer_left_empty_when_only_one_zad_var_set(monkeypatch) -> None:
    monkeypatch.setenv("WAGGLE_OIDC_ISSUER", "")
    monkeypatch.setenv("WAGGLE_OIDC_URL", "https://kc.example.com")
    monkeypatch.delenv("WAGGLE_OIDC_REALM", raising=False)
    s = Settings()  # type: ignore[call-arg]
    assert s.oidc_issuer == ""


def test_cookie_secure_property_only_in_production(monkeypatch) -> None:
    monkeypatch.setenv("WAGGLE_ENVIRONMENT", "production")
    s = Settings()  # type: ignore[call-arg]
    assert s.cookie_secure is True
    monkeypatch.setenv("WAGGLE_ENVIRONMENT", "test")
    s = Settings()  # type: ignore[call-arg]
    assert s.cookie_secure is False


def test_allowed_origins_list_strips_whitespace(monkeypatch) -> None:
    monkeypatch.setenv("WAGGLE_ALLOWED_ORIGINS", " http://a , http://b , ")
    s = Settings()  # type: ignore[call-arg]
    assert s.allowed_origins_list == ["http://a", "http://b"]


# ---------------------------------------------------------------------------
# security: public-host happy path requires a successful gethostbyname.
# Mock socket.gethostbyname to return a public IP.
# ---------------------------------------------------------------------------


def test_validate_base_url_safe_accepts_resolvable_public_host() -> None:
    with patch("waggle.security.socket.gethostbyname", return_value="93.184.216.34"):
        assert validate_base_url_safe("https://chat.example.com/api") == (
            "https://chat.example.com/api"
        )


# ---------------------------------------------------------------------------
# crypto_bundle: short-key error paths
# ---------------------------------------------------------------------------


def test_encrypt_bundle_payload_rejects_short_key() -> None:
    import base64

    short = base64.urlsafe_b64encode(b"only-16-bytes-here").decode("ascii")
    with pytest.raises(ValueError, match="32 bytes"):
        crypto_bundle.encrypt_bundle_payload(b"hello", short)


def test_decrypt_bundle_payload_rejects_short_key() -> None:
    import base64

    short = base64.urlsafe_b64encode(b"only-16-bytes-here").decode("ascii")
    with pytest.raises(ValueError, match="32 bytes"):
        crypto_bundle.decrypt_bundle_payload("anything", "anything", short)


def test_bundle_round_trip_via_random_key() -> None:
    key = crypto_bundle.generate_recovery_key()
    plain = b'{"hello": "world"}'
    ct, nonce = crypto_bundle.encrypt_bundle_payload(plain, key)
    out = crypto_bundle.decrypt_bundle_payload(ct, nonce, key)
    assert out == plain


def test_bundle_decrypt_with_wrong_key_raises() -> None:
    key1 = crypto_bundle.generate_recovery_key()
    key2 = crypto_bundle.generate_recovery_key()
    ct, nonce = crypto_bundle.encrypt_bundle_payload(b"secret", key1)
    from cryptography.exceptions import InvalidTag

    with pytest.raises(InvalidTag):
        crypto_bundle.decrypt_bundle_payload(ct, nonce, key2)


# ---------------------------------------------------------------------------
# portable_data._coerce_bundle
# ---------------------------------------------------------------------------


def test_coerce_bundle_adds_encrypted_false_when_missing() -> None:
    out = _coerce_bundle({"format_version": 1, "cards": []})
    assert out["encrypted"] is False


def test_coerce_bundle_keeps_existing_encrypted() -> None:
    out = _coerce_bundle({"format_version": 1, "encrypted": True})
    assert out["encrypted"] is True


def test_coerce_bundle_passes_through_non_dict() -> None:
    assert _coerce_bundle("not a dict") == "not a dict"
    assert _coerce_bundle(None) is None


# ---------------------------------------------------------------------------
# settings_service: update branches
# ---------------------------------------------------------------------------


async def test_settings_service_creates_default_row(session, user_id) -> None:
    row = await settings_service.get_settings_row(session, user_id)
    assert row.user_id == user_id


async def test_settings_service_returns_existing_row(session, user_id) -> None:
    row1 = await settings_service.get_settings_row(session, user_id)
    row1.theme = "dark"
    await session.flush()
    row2 = await settings_service.get_settings_row(session, user_id)
    assert row2.user_id == user_id
    assert row2.theme == "dark"


async def test_settings_service_updates_only_provided_fields(session, user_id) -> None:
    # All None -> nothing changes besides updated_at.
    await settings_service.update_settings(session, user_id)

    # Update only sync_interval_seconds.
    row = await settings_service.update_settings(session, user_id, sync_interval_seconds=42)
    assert row.sync_interval_seconds == 42

    # Update only theme.
    row = await settings_service.update_settings(session, user_id, theme="dark")
    assert row.theme == "dark"
    # sync_interval_seconds preserved.
    assert row.sync_interval_seconds == 42

    # Update only open_links_in_desktop_app.
    row = await settings_service.update_settings(session, user_id, open_links_in_desktop_app=True)
    assert row.open_links_in_desktop_app is True
    assert row.theme == "dark"


# ---------------------------------------------------------------------------
# account_service: full sweep
# ---------------------------------------------------------------------------


@pytest.fixture
async def two_users(session) -> tuple[User, User]:
    a = User(oidc_sub="acct-svc-a", email="a@example.com")
    b = User(oidc_sub="acct-svc-b", email="b@example.com")
    session.add_all([a, b])
    await session.flush()
    return a, b


async def _mk_account(session, user_id, token, secret, meta):
    """Create a mattermost account; base_url taken from meta['base_url']."""
    return await account_service.create_account(
        session,
        user_id=user_id,
        provider="mattermost",
        base_url=meta["base_url"],
        token=token,
        secret_key=secret,
        meta=meta,
    )


async def test_get_account_returns_none_when_missing(session, two_users) -> None:
    a, _ = two_users
    assert await account_service.get_accounts_for_provider(session, a.id, "mattermost") == []


async def test_set_account_creates_then_updates(session, two_users, secret_key_bytes) -> None:
    a, _ = two_users
    secret = secret_key_bytes.decode("ascii")
    new = await account_service.create_account(
        session,
        user_id=a.id,
        provider="mattermost",
        base_url="https://chat.example.com",
        token="t1",
        secret_key=secret,
        meta={"base_url": "https://chat.example.com"},
    )
    assert new.id is not None
    assert new.status == "ok"

    # Update path: replace_token swaps the token + meta on the same row.
    same = await account_service.replace_token(
        session,
        new,
        token="t2",
        secret_key=secret,
        meta={"base_url": "https://chat.other.com"},
    )
    assert same.id == new.id
    assert same.meta["base_url"] == "https://chat.other.com"
    assert same.status_detail is None


async def test_get_all_accounts_filters_by_user(session, two_users, secret_key_bytes) -> None:
    a, b = two_users
    secret = secret_key_bytes.decode("ascii")
    await _mk_account(session, a.id, "ta", secret, {"base_url": "https://chat.a"})
    await _mk_account(session, b.id, "tb", secret, {"base_url": "https://chat.b"})

    a_list = await account_service.get_all_accounts(session, a.id)
    assert {acc.user_id for acc in a_list} == {a.id}
    assert len(a_list) == 1


async def test_delete_account_returns_false_when_absent(
    session, two_users, secret_key_bytes
) -> None:
    a, _ = two_users
    deleted, refs = await account_service.delete_account_by_id(session, a.id, uuid.uuid4())
    assert deleted is False
    assert refs == []


async def test_delete_account_returns_true_when_present(
    session, two_users, secret_key_bytes
) -> None:
    a, _ = two_users
    secret = secret_key_bytes.decode("ascii")
    acc = await _mk_account(session, a.id, "tx", secret, {"base_url": "https://chat.x"})
    deleted, _refs = await account_service.delete_account_by_id(session, a.id, acc.id)
    assert deleted is True
    assert await account_service.get_account_by_id(session, a.id, acc.id) is None


async def test_mark_account_status_default_detail_is_none(
    session, two_users, secret_key_bytes
) -> None:
    a, _ = two_users
    secret = secret_key_bytes.decode("ascii")
    acc = await _mk_account(session, a.id, "tx", secret, {"base_url": "https://chat.x"})
    # detail defaults to None: clears any prior status_detail.
    acc.status_detail = "stale"
    await account_service.mark_account_status(session, acc, "error")
    await session.refresh(acc)
    assert acc.status == "error"
    assert acc.status_detail is None


async def test_mark_account_status_updates_existing(session, two_users, secret_key_bytes) -> None:
    a, _ = two_users
    secret = secret_key_bytes.decode("ascii")
    acc = await _mk_account(session, a.id, "tx", secret, {"base_url": "https://chat.x"})
    await account_service.mark_account_status(
        session, acc, status="error", detail="reauth required"
    )
    await session.refresh(acc)
    assert acc.status == "error"
    assert acc.status_detail == "reauth required"


async def test_set_next_sync_at_uses_jitter(session, two_users, secret_key_bytes) -> None:
    a, _ = two_users
    secret = secret_key_bytes.decode("ascii")
    acc = await _mk_account(session, a.id, "tx", secret, {"base_url": "https://chat.x"})
    base = utcnow()
    await account_service.set_next_sync_at(session, acc, interval_seconds=300)
    await session.refresh(acc)
    # next_sync_at within base + 300 +/- 30s window.
    delta = (acc.next_sync_at.replace(tzinfo=UTC) - base).total_seconds()
    assert 269 <= delta <= 331


async def test_increment_and_reset_failures(session, two_users, secret_key_bytes) -> None:
    a, _ = two_users
    secret = secret_key_bytes.decode("ascii")
    acc = await _mk_account(session, a.id, "tx", secret, {"base_url": "https://chat.x"})
    await account_service.increment_failures(session, acc)
    await account_service.increment_failures(session, acc)
    assert acc.consecutive_sync_failures == 2
    await account_service.reset_failures(session, acc)
    assert acc.consecutive_sync_failures == 0


async def test_list_due_accounts_returns_only_ok_status(
    session, two_users, secret_key_bytes
) -> None:
    a, b = two_users
    secret = secret_key_bytes.decode("ascii")
    ok = await _mk_account(session, a.id, "tx", secret, {"base_url": "https://chat.a"})
    bad = await _mk_account(session, b.id, "ty", secret, {"base_url": "https://chat.b"})
    bad.status = "error"
    await session.flush()

    due = await account_service.list_due_accounts(session)
    ids = {acc.id for acc in due}
    assert ok.id in ids
    assert bad.id not in ids


async def test_list_due_accounts_includes_those_past_next_sync(
    session, two_users, secret_key_bytes
) -> None:
    a, _ = two_users
    secret = secret_key_bytes.decode("ascii")
    acc = await _mk_account(session, a.id, "tx", secret, {"base_url": "https://chat.a"})
    acc.next_sync_at = utcnow() - timedelta(minutes=10)  # already due
    await session.flush()

    due = await account_service.list_due_accounts(session)
    assert acc.id in {x.id for x in due}


async def test_list_due_accounts_excludes_future_sync(session, two_users, secret_key_bytes) -> None:
    a, _ = two_users
    secret = secret_key_bytes.decode("ascii")
    acc = await _mk_account(session, a.id, "tx", secret, {"base_url": "https://chat.a"})
    acc.next_sync_at = utcnow() + timedelta(hours=1)  # not due yet
    await session.flush()

    due = await account_service.list_due_accounts(session)
    assert acc.id not in {x.id for x in due}


# ---------------------------------------------------------------------------
# import_service: error-mapping branches
# ---------------------------------------------------------------------------


async def test_decrypt_bundle_wraps_invalid_tag_as_problem() -> None:
    """Tampered ciphertext -> Problem(decryption_failed)."""
    from waggle.api.problems import Problem
    from waggle.schemas.portable_data import EncryptedBundle
    from waggle.services.import_service import decrypt_bundle

    bundle = EncryptedBundle(
        format_version=1,
        encrypted=True,
        cipher="aes-256-gcm",
        nonce="AAAAAAAAAAAAAAAA",  # 12-byte b64 garbage
        ciphertext="AAAAAAAAAAAAAAAA",
    )
    valid_key = crypto_bundle.generate_recovery_key()
    with pytest.raises(Problem) as exc:
        decrypt_bundle(bundle, recovery_key=valid_key)
    assert exc.value.status_code == 400
    assert "decryption-failed" in exc.value.type


async def test_decrypt_bundle_wraps_short_key_as_problem() -> None:
    """Recovery key not 32 bytes -> Problem(decryption_failed) (ValueError path)."""
    import base64

    from waggle.api.problems import Problem
    from waggle.schemas.portable_data import EncryptedBundle
    from waggle.services.import_service import decrypt_bundle

    key = crypto_bundle.generate_recovery_key()
    ct, nonce = crypto_bundle.encrypt_bundle_payload(b"x", key)
    bundle = EncryptedBundle(
        format_version=1,
        encrypted=True,
        cipher="aes-256-gcm",
        nonce=nonce,
        ciphertext=ct,
    )
    short = base64.urlsafe_b64encode(b"too-short").decode("ascii")
    with pytest.raises(Problem) as exc:
        decrypt_bundle(bundle, recovery_key=short)
    assert exc.value.status_code == 400


async def test_decrypt_bundle_wraps_invalid_payload_as_problem() -> None:
    """Decrypts fine but content is not valid PlainBundle JSON -> decrypted-payload-invalid."""
    from waggle.api.problems import Problem
    from waggle.schemas.portable_data import EncryptedBundle
    from waggle.services.import_service import decrypt_bundle

    key = crypto_bundle.generate_recovery_key()
    ct, nonce = crypto_bundle.encrypt_bundle_payload(b'{"bogus": "shape"}', key)
    bundle = EncryptedBundle(
        format_version=1,
        encrypted=True,
        cipher="aes-256-gcm",
        nonce=nonce,
        ciphertext=ct,
    )
    with pytest.raises(Problem) as exc:
        decrypt_bundle(bundle, recovery_key=key)
    assert exc.value.status_code == 400
    assert "decrypted-payload-invalid" in exc.value.type


async def test_apply_settings_merge_each_key_independently(session, user_id) -> None:
    """The merge-mode helper writes each key independently."""
    from waggle.schemas.portable_data import SettingsRecord
    from waggle.services.import_service import _apply_settings_partial

    await settings_service.update_settings(
        session, user_id, sync_interval_seconds=100, theme="light"
    )
    await session.flush()

    record = SettingsRecord(
        sync_interval_seconds=999,
        theme="dark",
        open_links_in_desktop_app=True,
    )

    await _apply_settings_partial(session, user_id=user_id, settings=record, keys=["theme"])
    await session.flush()
    row = await settings_service.get_settings_row(session, user_id)
    assert row.theme == "dark"
    assert row.sync_interval_seconds == 100  # unchanged

    await _apply_settings_partial(
        session, user_id=user_id, settings=record, keys=["sync_interval_seconds"]
    )
    await session.flush()
    row = await settings_service.get_settings_row(session, user_id)
    assert row.sync_interval_seconds == 999

    await _apply_settings_partial(
        session, user_id=user_id, settings=record, keys=["open_links_in_desktop_app"]
    )
    await session.flush()
    row = await settings_service.get_settings_row(session, user_id)
    assert row.open_links_in_desktop_app is True
