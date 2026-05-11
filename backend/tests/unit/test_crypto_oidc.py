"""Tests for OIDC token crypto helpers (waggle-oidc-refresh-v1 domain)."""

import pytest
from cryptography.fernet import InvalidToken

from waggle.crypto import (
    FERNET_DOMAIN,
    OIDC_REFRESH_DOMAIN,
    _derive_key,
    decrypt_oidc_token,
    encrypt_oidc_token,
)


def test_oidc_token_roundtrip(secret_key_bytes: bytes) -> None:
    plaintext = "oidc-refresh-token-abc123"
    ciphertext = encrypt_oidc_token(plaintext, secret_key_bytes)
    assert ciphertext != plaintext.encode()
    assert decrypt_oidc_token(ciphertext, secret_key_bytes) == plaintext


def test_oidc_domain_differs_from_fernet_domain() -> None:
    """OIDC and Mattermost domains must derive different keys (domain separation)."""
    secret = b"\x00" * 32
    k_fernet = _derive_key(secret, FERNET_DOMAIN)
    k_oidc = _derive_key(secret, OIDC_REFRESH_DOMAIN)
    assert k_fernet != k_oidc


def test_oidc_ciphertext_differs_from_mattermost_ciphertext(secret_key_bytes: bytes) -> None:
    """Encrypting the same plaintext with different domains yields different ciphertext."""
    from waggle.crypto import encrypt_token

    plaintext = "same-plaintext"
    ct_mm = encrypt_token(plaintext, secret_key_bytes)
    ct_oidc = encrypt_oidc_token(plaintext, secret_key_bytes)
    assert ct_mm != ct_oidc


def test_oidc_wrong_key_raises(secret_key_bytes: bytes) -> None:
    plaintext = "token"
    ciphertext = encrypt_oidc_token(plaintext, secret_key_bytes)
    other_key = b"Zm9v" * 16
    with pytest.raises(InvalidToken):
        decrypt_oidc_token(ciphertext, other_key)


def test_oidc_mattermost_key_cannot_decrypt_oidc_ciphertext(secret_key_bytes: bytes) -> None:
    """The Mattermost fernet cannot decrypt an OIDC ciphertext (domain isolation)."""
    from waggle.crypto import decrypt_token

    plaintext = "cross-domain-test"
    ciphertext = encrypt_oidc_token(plaintext, secret_key_bytes)
    with pytest.raises(InvalidToken):
        decrypt_token(ciphertext, secret_key_bytes)


def test_decrypt_oidc_token_respects_ttl():
    """Refresh-tokens encrypted Fernet-tokens moeten via ttl-param geweigerd
    worden als ze ouder zijn dan ttl_seconds."""
    import time

    import pytest
    from cryptography.fernet import InvalidToken

    from waggle.crypto import decrypt_oidc_token, encrypt_oidc_token

    secret = b"01234567890123456789012345678901"
    token = encrypt_oidc_token("plain-refresh-token", secret)

    # Without ttl: decrypts fine even after wait.
    assert decrypt_oidc_token(token, secret) == "plain-refresh-token"

    # With small ttl + small wait: should fail.
    time.sleep(2)
    with pytest.raises(InvalidToken):
        decrypt_oidc_token(token, secret, ttl_seconds=1)


def test_oidc_state_signing_key_derives_distinct_from_other_domains():
    """SessionMiddleware-secret moet via HKDF afgeleid zijn met eigen domein,
    niet de raw secret_key. Verifieer dat de afgeleide key uniek is per
    domein (collision tussen domeinen zou domain-separation breken)."""
    from waggle.crypto import (
        cookie_signing_key,
        oidc_state_signing_key,
    )

    secret = b"01234567890123456789012345678901"  # 32 random-ish bytes

    state_key = oidc_state_signing_key(secret)
    cookie_key = cookie_signing_key(secret)

    assert isinstance(state_key, bytes)
    assert len(state_key) == 32
    assert state_key != cookie_key
    # Use _derive_key directly to avoid relying on cryptography library's
    # private Fernet._signing_key attribute.
    fernet_derived = _derive_key(secret, FERNET_DOMAIN)
    assert state_key != fernet_derived


def test_multifernet_decrypts_legacy_token():
    """Token gencryptt met legacy-secret moet decryptbaar zijn nadat
    secret-rotation actief is (new + legacy in MultiFernet)."""
    from waggle.crypto import decrypt_token, encrypt_token

    legacy_secret = b"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"  # 32 bytes A
    new_secret = b"BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"  # 32 bytes B

    # Encrypt with legacy.
    legacy_token = encrypt_token("hello", legacy_secret)

    # Decrypt with new + legacy fallback - should work.
    plain = decrypt_token(legacy_token, new_secret, secret_legacy=legacy_secret)
    assert plain == "hello"


def test_multifernet_encrypt_uses_new_key_only():
    """Encrypt-pad gebruikt nieuwe key (eerste in lijst); legacy is alleen
    voor read-fallback."""
    from waggle.crypto import decrypt_token, encrypt_token

    legacy_secret = b"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    new_secret = b"BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"

    new_token = encrypt_token("hello", new_secret, secret_legacy=legacy_secret)

    # Plaint moet decryptbaar zijn met enkel new (= eerste key gebruikt).
    assert decrypt_token(new_token, new_secret) == "hello"


def test_multifernet_oidc_decrypts_legacy_token():
    """OIDC-token gencryptt met legacy-secret moet decryptbaar zijn met
    new+legacy via MultiFernet. Spiegelt MM-token-test maar dan via de OIDC
    HKDF-domain om beide code-paden te dekken."""
    from waggle.crypto import decrypt_oidc_token, encrypt_oidc_token

    legacy_secret = b"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    new_secret = b"BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"

    legacy_token = encrypt_oidc_token("oidc-refresh", legacy_secret)

    plain = decrypt_oidc_token(legacy_token, new_secret, secret_legacy=legacy_secret)
    assert plain == "oidc-refresh"


def test_hkdf_uses_non_zero_salt():
    """Verifieer dat _derive_key een vaste non-zero salt gebruikt - niet
    zero-salt-fallback uit RFC 5869. Test door te checken dat de afgeleide
    key verschilt van wat zero-salt zou geven."""
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF

    from waggle.crypto import FERNET_DOMAIN, _derive_key

    secret = b"01234567890123456789012345678901"

    # Verwachte key met onze applicatie-salt.
    actual = _derive_key(secret, FERNET_DOMAIN)

    # Wat een zero-salt-derivation zou opleveren.
    zero_salt_hkdf = HKDF(algorithm=hashes.SHA256(), length=32, salt=None, info=FERNET_DOMAIN)
    zero_salt_derived = zero_salt_hkdf.derive(secret)

    assert actual != zero_salt_derived  # We gebruiken een echte salt
    assert len(actual) == 32
