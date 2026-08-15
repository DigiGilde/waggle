"""Content-at-rest crypto: domain-scoped Fernet + the encrypted column types."""

import pytest
from cryptography.fernet import InvalidToken

from waggle.crypto import (
    CARD_CONTENT_DOMAIN,
    OUTGOING_CONTENT_DOMAIN,
    fernet_for_domain,
)
from waggle.models.base import EncryptedJSON, EncryptedText

SECRET = "0" * 43
OTHER = "1" * 43


def test_fernet_for_domain_round_trip() -> None:
    f = fernet_for_domain(CARD_CONTENT_DOMAIN, SECRET)
    assert f.decrypt(f.encrypt(b"geheim bericht")) == b"geheim bericht"


def test_domains_do_not_share_keys() -> None:
    card = fernet_for_domain(CARD_CONTENT_DOMAIN, SECRET)
    outgoing = fernet_for_domain(OUTGOING_CONTENT_DOMAIN, SECRET)
    with pytest.raises(InvalidToken):
        outgoing.decrypt(card.encrypt(b"x"))


def test_legacy_secret_keeps_old_ciphertext_readable() -> None:
    old = fernet_for_domain(CARD_CONTENT_DOMAIN, OTHER)
    rotated = fernet_for_domain(CARD_CONTENT_DOMAIN, SECRET, secret_legacy=OTHER)
    assert rotated.decrypt(old.encrypt(b"x")) == b"x"
    # Encrypt always uses the new key: the old fernet cannot read new output.
    with pytest.raises(InvalidToken):
        old.decrypt(rotated.encrypt(b"y"))


class TestEncryptedText:
    t = EncryptedText(CARD_CONTENT_DOMAIN)

    def test_round_trip(self) -> None:
        stored = self.t.process_bind_param("privénotitie", None)
        assert isinstance(stored, bytes)
        assert b"priv" not in stored
        assert self.t.process_result_value(stored, None) == "privénotitie"

    def test_none_passes_through(self) -> None:
        assert self.t.process_bind_param(None, None) is None
        assert self.t.process_result_value(None, None) is None


class TestEncryptedJSON:
    t = EncryptedJSON(CARD_CONTENT_DOMAIN)

    def test_round_trip(self) -> None:
        doc = {"message": "geheim", "reply_count": 3}
        stored = self.t.process_bind_param(doc, None)
        assert isinstance(stored, bytes)
        assert b"geheim" not in stored
        assert self.t.process_result_value(stored, None) == doc

    def test_none_passes_through(self) -> None:
        assert self.t.process_bind_param(None, None) is None
        assert self.t.process_result_value(None, None) is None


def test_encrypted_text_reads_legacy_ciphertext(monkeypatch) -> None:
    """During a rotation window the decorator must try the legacy key on decrypt."""
    from pydantic import SecretStr

    import waggle.config as config

    old = fernet_for_domain(CARD_CONTENT_DOMAIN, OTHER)
    stored = old.encrypt(b"oud")

    settings = config.get_settings()
    monkeypatch.setattr(settings, "secret_key", SecretStr(SECRET))
    monkeypatch.setattr(settings, "secret_key_legacy", SecretStr(OTHER))
    assert EncryptedText(CARD_CONTENT_DOMAIN).process_result_value(stored, None) == "oud"
