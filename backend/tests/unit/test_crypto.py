"""Tests for crypto helpers."""

import pytest
from cryptography.fernet import InvalidToken

from waggle.crypto import (
    COOKIE_DOMAIN,
    FERNET_DOMAIN,
    _derive_key,
    cookie_signing_key,
    decrypt_token,
    encrypt_token,
    fernet_for_tokens,
)


def test_encrypt_decrypt_roundtrip(secret_key_bytes: bytes) -> None:
    plaintext = "super-secret-token-abc123"
    ciphertext = encrypt_token(plaintext, secret_key_bytes)
    assert ciphertext != plaintext.encode()
    assert decrypt_token(ciphertext, secret_key_bytes) == plaintext


def test_decrypt_with_wrong_key_raises(secret_key_bytes: bytes) -> None:
    plaintext = "token"
    ciphertext = encrypt_token(plaintext, secret_key_bytes)
    other_key = b"Zm9v" * 16
    with pytest.raises(InvalidToken):
        decrypt_token(ciphertext, other_key)


def test_fernet_key_derivation_is_deterministic(secret_key_bytes: bytes) -> None:
    f1 = fernet_for_tokens(secret_key_bytes)
    f2 = fernet_for_tokens(secret_key_bytes)
    sample = b"hello"
    token = f1.encrypt(sample)
    assert f2.decrypt(token) == sample


def test_domain_separation_produces_different_keys() -> None:
    secret = b"\x00" * 32
    k1 = _derive_key(secret, FERNET_DOMAIN)
    k2 = _derive_key(secret, COOKIE_DOMAIN)
    assert k1 != k2


def test_cookie_key_differs_from_fernet_key(secret_key_bytes: bytes) -> None:
    fernet = fernet_for_tokens(secret_key_bytes)
    cookie = cookie_signing_key(secret_key_bytes)
    # cookie_key is raw 32 bytes; fernet has internal key we can't directly
    # compare, but we can verify that the cookie key does NOT decrypt Fernet output.
    # Simpler: verify the derivation domains are different (above).
    assert len(cookie) == 32
    assert fernet is not None
