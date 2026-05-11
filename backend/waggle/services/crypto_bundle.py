"""Bundle encryption with AES-256-GCM (NCSC-conformant).

Deliberately separated from crypto.py: that module derives keys from
WAGGLE_SECRET_KEY via HKDF for server-side primitives (cookie signing,
MM-token encryption). Bundle encryption uses a freshly generated random
key per export so an encrypted bundle can be imported on a different
Waggle instance with a different WAGGLE_SECRET_KEY.

The user receives the recovery key once at export time; we never store
it. Losing the key means the encrypted bundle cannot be decrypted.

Cipher: AES-256-GCM
  - 32-byte (256-bit) random key per export
  - 12-byte random nonce per encryption call
  - 16-byte authentication tag appended to ciphertext by AESGCM.encrypt()
  - No associated data (bundle format is self-describing)
"""

import base64
import os

from cryptography.hazmat.primitives.ciphers.aead import AESGCM


def generate_recovery_key() -> str:
    """Generate a fresh 256-bit random key encoded as URL-safe base64.

    Returns: 44-character URL-safe base64 string (32 bytes -> 44 chars with padding).
    """
    return base64.urlsafe_b64encode(AESGCM.generate_key(bit_length=256)).decode("ascii")


def encrypt_bundle_payload(plain_json: bytes, recovery_key: str) -> tuple[str, str]:
    """Encrypt plain bundle JSON with AES-256-GCM.

    Args:
        plain_json: raw JSON bytes to encrypt.
        recovery_key: URL-safe base64 string decoding to 32 bytes.

    Returns:
        (ciphertext_b64, nonce_b64) where:
          - ciphertext_b64 is URL-safe base64 of (ciphertext + 16-byte tag)
          - nonce_b64 is URL-safe base64 of the 12-byte nonce

    Raises:
        ValueError: if recovery_key does not decode to 32 bytes.
    """
    key = base64.urlsafe_b64decode(recovery_key.encode("ascii"))
    if len(key) != 32:
        raise ValueError("recovery key must decode to 32 bytes")
    nonce = os.urandom(12)
    ct_with_tag = AESGCM(key).encrypt(nonce, plain_json, associated_data=None)
    return (
        base64.urlsafe_b64encode(ct_with_tag).decode("ascii"),
        base64.urlsafe_b64encode(nonce).decode("ascii"),
    )


def decrypt_bundle_payload(ciphertext_b64: str, nonce_b64: str, recovery_key: str) -> bytes:
    """Decrypt an AES-256-GCM ciphertext back to plain bundle JSON bytes.

    Args:
        ciphertext_b64: URL-safe base64 of (ciphertext + 16-byte authentication tag).
        nonce_b64: URL-safe base64 of the 12-byte nonce used during encryption.
        recovery_key: URL-safe base64 string decoding to 32 bytes.

    Returns:
        Decrypted plaintext bytes.

    Raises:
        cryptography.exceptions.InvalidTag: wrong key, tampered ciphertext, or tampered nonce.
        ValueError: if recovery_key does not decode to 32 bytes.
    """
    key = base64.urlsafe_b64decode(recovery_key.encode("ascii"))
    if len(key) != 32:
        raise ValueError("recovery key must decode to 32 bytes")
    nonce = base64.urlsafe_b64decode(nonce_b64.encode("ascii"))
    ct_with_tag = base64.urlsafe_b64decode(ciphertext_b64.encode("ascii"))
    return AESGCM(key).decrypt(nonce, ct_with_tag, associated_data=None)
