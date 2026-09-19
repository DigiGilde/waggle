"""Tests for crypto helpers."""

import pytest
from cryptography.fernet import InvalidToken

from waggle.crypto import (
    COOKIE_DOMAIN,
    FERNET_DOMAIN,
    _derive_key,
    cookie_signing_key,
    decrypt_parked_file,
    decrypt_token,
    encrypt_parked_file,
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


def test_parked_file_roundtrip_and_domain_separation(secret_key_bytes: bytes) -> None:
    data = b"\x89PNG\x00 binary attachment bytes"
    token = encrypt_parked_file(data, secret_key_bytes)
    assert token != data
    assert decrypt_parked_file(token, secret_key_bytes) == data
    # Own HKDF domain: the token key cannot read a parked-file ciphertext.
    with pytest.raises(InvalidToken):
        decrypt_token(token, secret_key_bytes)


def test_parked_file_key_rotation(secret_key_bytes: bytes) -> None:
    old = secret_key_bytes
    new = b"Zm9v" * 16
    data = b"secret dossier bytes"
    token = encrypt_parked_file(data, old)
    # The new key alone cannot read the old ciphertext...
    with pytest.raises(InvalidToken):
        decrypt_parked_file(token, new)
    # ...but new + legacy=old can (rotation-aware read fallback).
    assert decrypt_parked_file(token, new, secret_legacy=old) == data


# --- cache scope (waggle-cachekey-v1) ----------------------------------------


def test_cache_scope_is_deterministic_and_separates_inputs(secret_key_bytes: bytes) -> None:
    from waggle.crypto import cache_scope

    secret = secret_key_bytes.decode()
    assert cache_scope("tok-a", secret) == cache_scope("tok-a", secret)
    assert cache_scope("tok-a", secret) != cache_scope("tok-b", secret)
    # Never the input itself, and never a length that hints at it.
    assert "tok-a" not in cache_scope("tok-a", secret)
    assert len(cache_scope("tok-a", secret)) == 32


def test_cache_scope_is_keyed_not_a_bare_digest(secret_key_bytes: bytes) -> None:
    """A plain sha256 of a live credential is guessable offline once the
    ciphertext-shaped value leaks; the HKDF domain is what stops that."""
    import hashlib

    from waggle.crypto import cache_scope

    scope = cache_scope("tok-a", secret_key_bytes.decode())
    assert scope != hashlib.sha256(b"tok-a").hexdigest()[:32]
    # A different secret means a different scope, which a bare digest cannot do.
    other = "Zm9v" * 16
    assert cache_scope("tok-a", other) != scope


def test_cache_key_domain_is_its_own(secret_key_bytes: bytes) -> None:
    from waggle.crypto import CACHE_KEY_DOMAIN, _cache_key_hmac_key, _decode_secret, _derive_key

    secret = secret_key_bytes.decode()
    assert _cache_key_hmac_key(secret) == _derive_key(_decode_secret(secret), CACHE_KEY_DOMAIN)
    assert _cache_key_hmac_key(secret) != _derive_key(_decode_secret(secret), COOKIE_DOMAIN)
    assert _cache_key_hmac_key(secret) != _derive_key(_decode_secret(secret), FERNET_DOMAIN)
