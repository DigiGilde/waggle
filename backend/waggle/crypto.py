"""Crypto primitives: HKDF-derived keys for token encryption and cookie signing.

The raw `WAGGLE_SECRET_KEY` is never used directly. Ten domains:
- `waggle-fernet-v1` -> Fernet key for token encryption (Mattermost tokens at rest)
- `waggle-cookie-v1` -> key for itsdangerous.TimedSerializer (session-cookie signing)
- `waggle-oidc-refresh-v1` -> Fernet key for OIDC refresh/access/id tokens at rest
- `waggle-oidc-state-v1` -> SessionMiddleware secret for transient PKCE-state cookie
- `waggle-parkedfile-v1` -> Fernet key for parked outgoing attachments at rest
- `waggle-cardcontent-v1` -> Fernet key for cards.source_data + cards.notes at rest
- `waggle-outgoing-v1` -> Fernet key for outgoing_posts.content at rest
- `waggle-plannedstatus-v1` -> Fernet key for planned_statuses.text at rest
- `waggle-iphash-v1` -> HMAC key for the pseudonymous origin marker in audit logs
- `waggle-cachekey-v1` -> HMAC key for the per-account label-cache scope

Domain separation ensures that compromising one domain does not affect the others.
"""

import base64
import hashlib
import hmac
from functools import lru_cache

from cryptography.fernet import Fernet, MultiFernet
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

FERNET_DOMAIN = b"waggle-fernet-v1"
COOKIE_DOMAIN = b"waggle-cookie-v1"
OIDC_REFRESH_DOMAIN = b"waggle-oidc-refresh-v1"
OIDC_STATE_DOMAIN = b"waggle-oidc-state-v1"
PARKED_FILE_DOMAIN = b"waggle-parkedfile-v1"
CARD_CONTENT_DOMAIN = b"waggle-cardcontent-v1"
OUTGOING_CONTENT_DOMAIN = b"waggle-outgoing-v1"
PLANNED_STATUS_DOMAIN = b"waggle-plannedstatus-v1"
IP_HASH_DOMAIN = b"waggle-iphash-v1"
CACHE_KEY_DOMAIN = b"waggle-cachekey-v1"

# Application-level HKDF salt. Fixed value (not rotatable) - prevents
# zero-salt fallback per RFC 5869. Versioned suffix for future bumps.
HKDF_SALT = b"waggle-2026"


def _decode_secret(secret: str | bytes) -> bytes:
    if isinstance(secret, str):
        secret = secret.encode("utf-8")
    return base64.urlsafe_b64decode(secret + b"=" * (-len(secret) % 4))


def _derive_key(secret: bytes, domain: bytes) -> bytes:
    hkdf = HKDF(algorithm=hashes.SHA256(), length=32, salt=HKDF_SALT, info=domain)
    return hkdf.derive(secret)


def fernet_for_tokens(
    secret: str | bytes,
    secret_legacy: str | bytes | None = None,
) -> Fernet | MultiFernet:
    """Return a Fernet (or MultiFernet for rotation-aware read-fallback).

    During key-rotation, pass both new (`secret`) and old (`secret_legacy`)
    so existing ciphertexts remain decryptable. Encrypt always uses the
    new key (first in MultiFernet's list).
    """
    new = Fernet(base64.urlsafe_b64encode(_derive_key(_decode_secret(secret), FERNET_DOMAIN)))
    if secret_legacy is None:
        return new
    legacy = Fernet(
        base64.urlsafe_b64encode(_derive_key(_decode_secret(secret_legacy), FERNET_DOMAIN))
    )
    return MultiFernet([new, legacy])


@lru_cache(maxsize=16)
def _cached_fernet(
    domain: bytes, secret: str | bytes, secret_legacy: str | bytes | None
) -> Fernet | MultiFernet:
    new = Fernet(base64.urlsafe_b64encode(_derive_key(_decode_secret(secret), domain)))
    if secret_legacy is None:
        return new
    legacy = Fernet(base64.urlsafe_b64encode(_derive_key(_decode_secret(secret_legacy), domain)))
    return MultiFernet([new, legacy])


def fernet_for_domain(
    domain: bytes,
    secret: str | bytes,
    secret_legacy: str | bytes | None = None,
) -> Fernet | MultiFernet:
    """Fernet for an HKDF domain; MultiFernet when a legacy secret is given.

    Cached: the encrypted column types call this per row, and the HKDF
    derivation should not run once per decrypted cell.
    """
    return _cached_fernet(domain, secret, secret_legacy)


@lru_cache(maxsize=4)
def ip_hash_key(secret: str | bytes) -> bytes:
    """HMAC key for pseudonymising a client IP in audit rows and log lines.

    Cached because the request middleware derives it on every request.
    """
    return _derive_key(_decode_secret(secret), IP_HASH_DOMAIN)


def cookie_signing_key(secret: str | bytes) -> bytes:
    return _derive_key(_decode_secret(secret), COOKIE_DOMAIN)


def oidc_state_signing_key(secret: str | bytes) -> bytes:
    """Derive the SessionMiddleware secret used for the PKCE-state cookie."""
    return _derive_key(_decode_secret(secret), OIDC_STATE_DOMAIN)


@lru_cache(maxsize=2)
def _cache_key_hmac_key(secret: str) -> bytes:
    return _derive_key(_decode_secret(secret), CACHE_KEY_DOMAIN)


def cache_scope(value: str, secret: str) -> str:
    """A stable, non-reversible label for `value`, for use as a cache key.

    Keyed rather than a bare digest: the input is a live Mattermost token, and
    a plain hash of a credential invites an offline guess.
    """
    return hmac.new(_cache_key_hmac_key(secret), value.encode(), hashlib.sha256).hexdigest()[:32]


def encrypt_token(
    plaintext: str,
    secret: str | bytes,
    *,
    secret_legacy: str | bytes | None = None,
) -> bytes:
    return fernet_for_tokens(secret, secret_legacy).encrypt(plaintext.encode("utf-8"))


def decrypt_token(
    ciphertext: bytes,
    secret: str | bytes,
    *,
    secret_legacy: str | bytes | None = None,
) -> str:
    return fernet_for_tokens(secret, secret_legacy).decrypt(ciphertext).decode("utf-8")


def _fernet_for_oidc(
    secret: str | bytes,
    secret_legacy: str | bytes | None = None,
) -> Fernet | MultiFernet:
    """Return a Fernet (or MultiFernet for rotation-aware read-fallback) for OIDC tokens."""
    new = Fernet(base64.urlsafe_b64encode(_derive_key(_decode_secret(secret), OIDC_REFRESH_DOMAIN)))
    if secret_legacy is None:
        return new
    legacy = Fernet(
        base64.urlsafe_b64encode(_derive_key(_decode_secret(secret_legacy), OIDC_REFRESH_DOMAIN))
    )
    return MultiFernet([new, legacy])


def encrypt_oidc_token(
    plaintext: str,
    secret: str | bytes,
    *,
    secret_legacy: str | bytes | None = None,
) -> bytes:
    """Encrypt an OIDC token (refresh/access/id) at rest.

    Uses a separate HKDF domain from Mattermost token encryption so that
    compromising one domain key does not affect the other.
    """
    return _fernet_for_oidc(secret, secret_legacy).encrypt(plaintext.encode("utf-8"))


def decrypt_oidc_token(
    ciphertext: bytes,
    secret: str | bytes,
    *,
    ttl_seconds: int | None = None,
    secret_legacy: str | bytes | None = None,
) -> str:
    """Decrypt an OIDC token previously encrypted with encrypt_oidc_token.

    When ttl_seconds is given, raises cryptography.fernet.InvalidToken if the
    Fernet timestamp is older than that bound. Used to limit replay-window for
    refresh-tokens (matched to oidc_session.expires_at + buffer).

    When secret_legacy is given, tries both new and legacy keys (MultiFernet
    rotation pattern) so tokens encrypted under the old key remain readable
    during a key-rotation window.
    """
    fernet = _fernet_for_oidc(secret, secret_legacy)
    if ttl_seconds is not None:
        return fernet.decrypt(ciphertext, ttl=ttl_seconds).decode("utf-8")
    return fernet.decrypt(ciphertext).decode("utf-8")


def _fernet_for_parked_file(
    secret: str | bytes,
    secret_legacy: str | bytes | None = None,
) -> Fernet | MultiFernet:
    """Return a Fernet (or MultiFernet for rotation-aware read-fallback) for parked files."""
    new = Fernet(base64.urlsafe_b64encode(_derive_key(_decode_secret(secret), PARKED_FILE_DOMAIN)))
    if secret_legacy is None:
        return new
    legacy = Fernet(
        base64.urlsafe_b64encode(_derive_key(_decode_secret(secret_legacy), PARKED_FILE_DOMAIN))
    )
    return MultiFernet([new, legacy])


def encrypt_parked_file(
    data: bytes,
    secret: str | bytes,
    *,
    secret_legacy: str | bytes | None = None,
) -> bytes:
    """Encrypt a parked outgoing attachment at rest.

    Own HKDF domain, so compromising the token or OIDC key does not expose
    attachments. Operates on raw bytes (files, not text).
    """
    return _fernet_for_parked_file(secret, secret_legacy).encrypt(data)


def decrypt_parked_file(
    token: bytes,
    secret: str | bytes,
    *,
    secret_legacy: str | bytes | None = None,
) -> bytes:
    """Decrypt a parked attachment previously encrypted with encrypt_parked_file."""
    return _fernet_for_parked_file(secret, secret_legacy).decrypt(token)
