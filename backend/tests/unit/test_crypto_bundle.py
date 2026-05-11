"""Tests for crypto_bundle service (AES-256-GCM)."""

import pytest
from cryptography.exceptions import InvalidTag

from waggle.services.crypto_bundle import (
    decrypt_bundle_payload,
    encrypt_bundle_payload,
    generate_recovery_key,
)


def test_generate_recovery_key_returns_44_char_url_safe_base64() -> None:
    key = generate_recovery_key()
    assert isinstance(key, str)
    # 32 random bytes -> URL-safe base64 -> 44 chars (with `=` padding).
    assert len(key) == 44
    # URL-safe base64 alphabet: A-Z, a-z, 0-9, `-`, `_`, `=`.
    assert all(c.isalnum() or c in "-_=" for c in key)


def test_generate_recovery_key_is_random() -> None:
    keys = {generate_recovery_key() for _ in range(20)}
    assert len(keys) == 20  # extremely unlikely collision


def test_generate_recovery_key_has_256_bits_entropy() -> None:
    """Key decodes to exactly 32 bytes (256 bits)."""
    import base64

    key = generate_recovery_key()
    raw = base64.urlsafe_b64decode(key.encode("ascii"))
    assert len(raw) == 32


def test_encrypt_decrypt_roundtrip() -> None:
    key = generate_recovery_key()
    plain = b'{"format_version": 1, "data": {}}'
    ciphertext_b64, nonce_b64 = encrypt_bundle_payload(plain, key)
    assert isinstance(ciphertext_b64, str)
    assert isinstance(nonce_b64, str)
    assert ciphertext_b64 != plain.decode()
    recovered = decrypt_bundle_payload(ciphertext_b64, nonce_b64, key)
    assert recovered == plain


def test_decrypt_with_wrong_key_raises_invalid_tag() -> None:
    key1 = generate_recovery_key()
    key2 = generate_recovery_key()
    ciphertext_b64, nonce_b64 = encrypt_bundle_payload(b"secret", key1)
    with pytest.raises(InvalidTag):
        decrypt_bundle_payload(ciphertext_b64, nonce_b64, key2)


def test_decrypt_tampered_ciphertext_raises_invalid_tag() -> None:
    import base64

    key = generate_recovery_key()
    ciphertext_b64, nonce_b64 = encrypt_bundle_payload(b"secret payload", key)
    # Decode, flip one byte in the ciphertext body (not the tag), re-encode.
    raw = bytearray(base64.urlsafe_b64decode(ciphertext_b64.encode("ascii")))
    raw[0] ^= 0xFF
    tampered = base64.urlsafe_b64encode(bytes(raw)).decode("ascii")
    with pytest.raises(InvalidTag):
        decrypt_bundle_payload(tampered, nonce_b64, key)


def test_decrypt_tampered_nonce_raises_invalid_tag() -> None:
    import base64

    key = generate_recovery_key()
    ciphertext_b64, nonce_b64 = encrypt_bundle_payload(b"secret payload", key)
    # Flip one byte in the nonce.
    raw_nonce = bytearray(base64.urlsafe_b64decode(nonce_b64.encode("ascii")))
    raw_nonce[0] ^= 0xFF
    tampered_nonce = base64.urlsafe_b64encode(bytes(raw_nonce)).decode("ascii")
    with pytest.raises(InvalidTag):
        decrypt_bundle_payload(ciphertext_b64, tampered_nonce, key)


def test_encrypt_produces_different_ciphertext_for_same_input() -> None:
    """AES-GCM uses a random 12-byte nonce per call, so outputs always differ."""
    key = generate_recovery_key()
    c1, n1 = encrypt_bundle_payload(b"same input", key)
    c2, n2 = encrypt_bundle_payload(b"same input", key)
    # Both ciphertext and nonce should differ (random nonce).
    assert n1 != n2
    assert c1 != c2


def test_decrypt_with_malformed_key_raises() -> None:
    """A key that does not decode to 32 bytes raises ValueError."""
    ciphertext_b64, nonce_b64 = encrypt_bundle_payload(b"x", generate_recovery_key())
    with pytest.raises((InvalidTag, ValueError)):
        decrypt_bundle_payload(ciphertext_b64, nonce_b64, "not-a-real-key")
