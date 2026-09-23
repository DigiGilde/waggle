"""Tests for portable_data Pydantic schemas."""

import uuid

import pytest
from pydantic import ValidationError

from waggle.schemas.portable_data import (
    CardRecord,
    EncryptedBundle,
    ImportRequest,
    OutgoingPostRecord,
    PlainBundle,
    SettingsRecord,
)

_CARD_ID = uuid.UUID("00000000-0000-0000-0000-0000000abc12")


def _make_card_dict(**overrides):
    base = {
        "id": str(_CARD_ID),
        "source": "mattermost",
        "source_id": "post-1",
        "track": "todo",
        "position": 200,
        "bubble_up_at": None,
        "viewed_at": None,
        "source_data": {"channel_id": "ch1"},
        "notes": "",
        "created_at": "2026-03-01T12:00:00Z",
        "updated_at": "2026-03-01T12:00:00Z",
    }
    base.update(overrides)
    return base


def _make_settings_dict():
    return {
        "sync_interval_seconds": 300,
        "theme": "dark",
        "open_links_in_desktop_app": False,
    }


def _make_plain_bundle_dict():
    return {
        "format_version": 1,
        "exported_at": "2026-04-27T10:00:00Z",
        "data": {
            "cards": [_make_card_dict()],
            "settings": _make_settings_dict(),
        },
    }


def test_plain_bundle_parses_valid_input() -> None:
    bundle = PlainBundle.model_validate(_make_plain_bundle_dict())
    assert bundle.format_version == 1
    assert len(bundle.data.cards) == 1
    assert bundle.data.cards[0].source == "mattermost"


def test_plain_bundle_rejects_extra_top_level_field() -> None:
    payload = _make_plain_bundle_dict()
    payload["extra"] = "not allowed"
    with pytest.raises(ValidationError) as exc:
        PlainBundle.model_validate(payload)
    assert "extra" in str(exc.value).lower()


def test_plain_bundle_rejects_missing_format_version() -> None:
    payload = _make_plain_bundle_dict()
    del payload["format_version"]
    with pytest.raises(ValidationError):
        PlainBundle.model_validate(payload)


def test_plain_bundle_rejects_unsupported_format_version() -> None:
    payload = _make_plain_bundle_dict()
    payload["format_version"] = 2
    with pytest.raises(ValidationError):
        PlainBundle.model_validate(payload)


def test_card_record_ignores_unknown_field_for_forward_compat() -> None:
    card = _make_card_dict(future_field="ignored")
    record = CardRecord.model_validate(card)
    # Field is silently dropped, no ValidationError
    assert not hasattr(record, "future_field")
    assert record.id == _CARD_ID


def test_card_record_rejects_invalid_track() -> None:
    card = _make_card_dict(track="not_a_track")
    with pytest.raises(ValidationError):
        CardRecord.model_validate(card)


def test_card_record_accepts_the_pre_todo_inbox_track() -> None:
    """Bundles exported before the inbox -> todo rename must keep parsing."""
    from waggle.models.card import CardTrack

    card = _make_card_dict(track="inbox")
    record = CardRecord.model_validate(card)
    assert record.track is CardTrack.TODO


def test_card_record_accepts_the_current_todo_track() -> None:
    from waggle.models.card import CardTrack

    card = _make_card_dict(track="todo")
    record = CardRecord.model_validate(card)
    assert record.track is CardTrack.TODO


def test_card_record_rejects_invalid_source() -> None:
    card = _make_card_dict(source="github")
    with pytest.raises(ValidationError):
        CardRecord.model_validate(card)


def test_card_record_rejects_position_out_of_range() -> None:
    card = _make_card_dict(position=-1)
    with pytest.raises(ValidationError):
        CardRecord.model_validate(card)


def test_settings_record_rejects_low_sync_interval() -> None:
    s = _make_settings_dict()
    s["sync_interval_seconds"] = 10
    with pytest.raises(ValidationError):
        SettingsRecord.model_validate(s)


def test_settings_record_rejects_high_sync_interval() -> None:
    s = _make_settings_dict()
    s["sync_interval_seconds"] = 99999
    with pytest.raises(ValidationError):
        SettingsRecord.model_validate(s)


def test_settings_record_rejects_invalid_theme() -> None:
    s = _make_settings_dict()
    s["theme"] = "solarized"
    with pytest.raises(ValidationError):
        SettingsRecord.model_validate(s)


def test_settings_record_defaults_shortcuts_enabled_when_missing() -> None:
    """A bundle exported before shortcuts_enabled existed has no such key."""
    s = _make_settings_dict()
    assert "shortcuts_enabled" not in s
    record = SettingsRecord.model_validate(s)
    assert record.shortcuts_enabled is True


def test_settings_record_reads_explicit_shortcuts_enabled() -> None:
    s = _make_settings_dict()
    s["shortcuts_enabled"] = False
    record = SettingsRecord.model_validate(s)
    assert record.shortcuts_enabled is False


def test_settings_record_defaults_group_unread_by_team_off_when_missing() -> None:
    s = _make_settings_dict()
    assert "group_unread_by_team" not in s
    assert SettingsRecord.model_validate(s).group_unread_by_team is False


def test_settings_record_defaults_spellcheck_enabled_on_when_missing() -> None:
    s = _make_settings_dict()
    assert "spellcheck_enabled" not in s
    assert SettingsRecord.model_validate(s).spellcheck_enabled is True


def _make_outgoing_post_dict(**overrides):
    base = {
        "id": str(uuid.uuid4()),
        "card_id": None,
        "state": "draft",
        "content": "hi",
        "created_at": "2026-03-01T12:00:00Z",
        "updated_at": "2026-03-01T12:00:00Z",
    }
    base.update(overrides)
    return base


def test_outgoing_post_record_accepts_terminal_states() -> None:
    for state in ("draft", "scheduled", "sent", "cancelled", "failed"):
        record = OutgoingPostRecord.model_validate(_make_outgoing_post_dict(state=state))
        assert record.model_dump(mode="json")["state"] == state


def test_outgoing_post_record_rejects_sending() -> None:
    """An export never carries a post mid-send; "sending" is not exportable.

    The message must stay a plain sentence: a Literal of enum members lets
    Pydantic's own message through, which renders enum members via repr()
    (`<OutgoingState.DRAFT: 'draft'>, ...`) straight into a user-facing error.
    """
    with pytest.raises(ValidationError) as exc:
        OutgoingPostRecord.model_validate(_make_outgoing_post_dict(state="sending"))
    detail = str(exc.value)
    assert "een bericht dat nog verzonden wordt hoort niet in een bundel" in detail
    assert "OutgoingState" not in detail
    assert "<" not in detail


def test_outgoing_post_record_rejects_unknown_state() -> None:
    with pytest.raises(ValidationError):
        OutgoingPostRecord.model_validate(_make_outgoing_post_dict(state="not_a_state"))


def test_encrypted_bundle_parses() -> None:
    bundle = EncryptedBundle.model_validate(
        {
            "format_version": 1,
            "encrypted": True,
            "cipher": "aes-256-gcm",
            "nonce": "AAAAAAAAAAAAAAAA",  # 12 bytes -> 16-char base64
            "ciphertext": "abc",
        }
    )
    assert bundle.encrypted is True
    assert bundle.cipher == "aes-256-gcm"
    assert bundle.nonce == "AAAAAAAAAAAAAAAA"


def test_encrypted_bundle_rejects_wrong_cipher() -> None:
    with pytest.raises(ValidationError):
        EncryptedBundle.model_validate(
            {
                "format_version": 1,
                "encrypted": True,
                "cipher": "fernet-v1",
                "nonce": "AAAAAAAAAAAAAAAA",
                "ciphertext": "abc",
            }
        )


def test_encrypted_bundle_rejects_missing_nonce() -> None:
    with pytest.raises(ValidationError):
        EncryptedBundle.model_validate(
            {
                "format_version": 1,
                "encrypted": True,
                "cipher": "aes-256-gcm",
                "ciphertext": "abc",
            }
        )


def test_import_request_with_plain_bundle() -> None:
    req = ImportRequest.model_validate(
        {
            "mode": "merge",
            "bundle": _make_plain_bundle_dict(),
        }
    )
    assert req.mode == "merge"
    assert isinstance(req.bundle, PlainBundle)
    assert req.recovery_key is None
    assert req.apply_settings == []


def test_import_request_with_encrypted_bundle_and_recovery_key() -> None:
    req = ImportRequest.model_validate(
        {
            "mode": "replace",
            "bundle": {
                "format_version": 1,
                "encrypted": True,
                "cipher": "aes-256-gcm",
                "nonce": "AAAAAAAAAAAAAAAA",
                "ciphertext": "abc",
            },
            "recovery_key": "the-key",
            "apply_settings": ["theme"],
        }
    )
    assert req.mode == "replace"
    assert isinstance(req.bundle, EncryptedBundle)
    assert req.recovery_key == "the-key"
    assert req.apply_settings == ["theme"]


def test_import_request_rejects_invalid_mode() -> None:
    with pytest.raises(ValidationError):
        ImportRequest.model_validate(
            {
                "mode": "obliterate",
                "bundle": _make_plain_bundle_dict(),
            }
        )
