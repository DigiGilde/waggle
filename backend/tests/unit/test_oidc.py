"""Unit tests for validate_id_token in waggle.integrations.oidc.

Uses a freshly generated RSA key pair per test session to sign minimal JWTs
without needing a live Keycloak instance.

authlib.jose is deprecated in authlib 1.7+ in favour of joserfc; the warning
is suppressed globally via pyproject.toml [tool.pytest.ini_options].filterwarnings.
"""

from __future__ import annotations

import time

import pytest
from authlib.jose import JsonWebKey, RSAKey
from authlib.jose import jwt as authlib_jwt
from cryptography.hazmat.backends import default_backend
from cryptography.hazmat.primitives.asymmetric import rsa

from waggle.integrations import oidc as oidc_mod
from waggle.integrations.oidc import validate_id_token

# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------

ISSUER = "https://keycloak.example.com/realms/waggle"
CLIENT_ID = "waggle-app"


@pytest.fixture(autouse=True)
def _clear_jti_cache():
    """Clear the in-process JTI cache before each test to avoid cross-test pollution."""
    oidc_mod._jti_cache.clear()
    yield
    oidc_mod._jti_cache.clear()


@pytest.fixture(scope="module")
def rsa_keys():
    """Generate a single RSA key pair for the whole module."""
    private_key = rsa.generate_private_key(
        public_exponent=65537, key_size=2048, backend=default_backend()
    )
    private_jwk = RSAKey.import_key(private_key)
    public_jwk = RSAKey.import_key(private_key.public_key())
    jwks = JsonWebKey.import_key_set({"keys": [public_jwk.as_dict()]})
    return private_jwk, jwks


@pytest.fixture
def oidc_settings(settings_override):
    """Return a Settings-like object with OIDC fields configured."""
    settings_override.oidc_issuer = ISSUER
    settings_override.oidc_client_id = CLIENT_ID
    return settings_override


@pytest.fixture
def settings_override():
    """Minimal settings stub for OIDC validation tests."""
    from unittest.mock import MagicMock

    s = MagicMock()
    s.oidc_issuer = ISSUER
    s.oidc_client_id = CLIENT_ID
    return s


def _make_token(private_jwk, payload: dict) -> str:
    token_bytes = authlib_jwt.encode({"alg": "RS256"}, payload, private_jwk)
    return token_bytes.decode("utf-8") if isinstance(token_bytes, bytes) else token_bytes


def _base_claims() -> dict:
    now = int(time.time())
    return {
        "iss": ISSUER,
        "sub": "user-abc",
        "aud": CLIENT_ID,
        "exp": now + 300,
        "iat": now,
    }


# ---------------------------------------------------------------------------
# Happy path
# ---------------------------------------------------------------------------


def test_valid_id_token_returns_claims(rsa_keys, settings_override) -> None:
    private_jwk, jwks = rsa_keys
    token = _make_token(private_jwk, _base_claims())
    result = validate_id_token(token, jwks, settings_override)
    assert result is not None
    assert result["sub"] == "user-abc"
    assert result["iss"] == ISSUER


def test_valid_token_with_azp_instead_of_aud(rsa_keys, settings_override) -> None:
    """Keycloak access tokens put client_id in azp, not aud."""
    private_jwk, jwks = rsa_keys
    claims = _base_claims()
    claims["aud"] = "account"  # different audience
    claims["azp"] = CLIENT_ID  # but azp matches
    token = _make_token(private_jwk, claims)
    result = validate_id_token(token, jwks, settings_override)
    assert result is not None


def test_valid_token_with_aud_as_list(rsa_keys, settings_override) -> None:
    """aud can be a list of strings."""
    private_jwk, jwks = rsa_keys
    claims = _base_claims()
    claims["aud"] = [CLIENT_ID, "other-client"]
    token = _make_token(private_jwk, claims)
    result = validate_id_token(token, jwks, settings_override)
    assert result is not None


# ---------------------------------------------------------------------------
# Issuer rejection
# ---------------------------------------------------------------------------


def test_wrong_issuer_rejected(rsa_keys, settings_override) -> None:
    private_jwk, jwks = rsa_keys
    claims = _base_claims()
    claims["iss"] = "https://evil.example.com/realms/attack"
    token = _make_token(private_jwk, claims)
    result = validate_id_token(token, jwks, settings_override)
    assert result is None


# ---------------------------------------------------------------------------
# Audience rejection
# ---------------------------------------------------------------------------


def test_wrong_aud_and_no_azp_rejected(rsa_keys, settings_override) -> None:
    private_jwk, jwks = rsa_keys
    claims = _base_claims()
    claims["aud"] = "some-other-client"
    token = _make_token(private_jwk, claims)
    result = validate_id_token(token, jwks, settings_override)
    assert result is None


def test_wrong_aud_wrong_azp_rejected(rsa_keys, settings_override) -> None:
    private_jwk, jwks = rsa_keys
    claims = _base_claims()
    claims["aud"] = "other"
    claims["azp"] = "also-other"
    token = _make_token(private_jwk, claims)
    result = validate_id_token(token, jwks, settings_override)
    assert result is None


# ---------------------------------------------------------------------------
# Expiry / iat rejection
# ---------------------------------------------------------------------------


def test_expired_token_rejected(rsa_keys, settings_override) -> None:
    private_jwk, jwks = rsa_keys
    now = int(time.time())
    claims = _base_claims()
    claims["exp"] = now - 10  # already expired
    claims["iat"] = now - 310
    token = _make_token(private_jwk, claims)
    result = validate_id_token(token, jwks, settings_override)
    assert result is None


def test_iat_too_far_in_future_rejected(rsa_keys, settings_override) -> None:
    """Tokens with iat more than 5 minutes in the future are rejected."""
    private_jwk, jwks = rsa_keys
    now = int(time.time())
    claims = _base_claims()
    claims["iat"] = now + 400  # 6+ minutes in future
    claims["exp"] = now + 700
    token = _make_token(private_jwk, claims)
    result = validate_id_token(token, jwks, settings_override)
    assert result is None


# ---------------------------------------------------------------------------
# Nonce validation
# ---------------------------------------------------------------------------


def test_nonce_match_accepted(rsa_keys, settings_override) -> None:
    """Token met overeenkomende nonce wordt geaccepteerd."""
    private_jwk, jwks = rsa_keys
    claims = _base_claims()
    claims["nonce"] = "expected-nonce-abc123"
    token = _make_token(private_jwk, claims)
    result = validate_id_token(
        token, jwks, settings_override, expected_nonce="expected-nonce-abc123"
    )
    assert result is not None
    assert result["nonce"] == "expected-nonce-abc123"


def test_nonce_mismatch_rejected(rsa_keys, settings_override) -> None:
    """Token met verkeerde nonce wordt afgewezen als expected_nonce is opgegeven."""
    private_jwk, jwks = rsa_keys
    claims = _base_claims()
    claims["nonce"] = "attacker-nonce"
    token = _make_token(private_jwk, claims)
    result = validate_id_token(
        token, jwks, settings_override, expected_nonce="expected-nonce-abc123"
    )
    assert result is None


def test_nonce_missing_in_token_rejected(rsa_keys, settings_override) -> None:
    """Token zonder nonce-claim wordt afgewezen als expected_nonce is opgegeven."""
    private_jwk, jwks = rsa_keys
    claims = _base_claims()
    # No 'nonce' claim in token
    token = _make_token(private_jwk, claims)
    result = validate_id_token(
        token, jwks, settings_override, expected_nonce="expected-nonce-abc123"
    )
    assert result is None


def test_no_expected_nonce_accepts_token_without_nonce(rsa_keys, settings_override) -> None:
    """Zonder expected_nonce wordt de nonce-claim niet gecontroleerd."""
    private_jwk, jwks = rsa_keys
    claims = _base_claims()
    token = _make_token(private_jwk, claims)
    # No expected_nonce passed - nonce check is skipped entirely.
    result = validate_id_token(token, jwks, settings_override)
    assert result is not None


# ---------------------------------------------------------------------------
# JTI replay protection
# ---------------------------------------------------------------------------


def test_jti_first_use_accepted(rsa_keys, settings_override) -> None:
    """Token met nieuw jti wordt geaccepteerd."""
    private_jwk, jwks = rsa_keys
    claims = _base_claims()
    claims["jti"] = "unique-jti-001"
    token = _make_token(private_jwk, claims)
    result = validate_id_token(token, jwks, settings_override)
    assert result is not None
    assert result["jti"] == "unique-jti-001"


def test_jti_replay_rejected(rsa_keys, settings_override) -> None:
    """Tweede aanbieding van hetzelfde jti wordt afgewezen (replay-aanval)."""
    private_jwk, jwks = rsa_keys
    claims = _base_claims()
    claims["jti"] = "replay-jti-002"
    token = _make_token(private_jwk, claims)

    # First submission is accepted and the jti is stored.
    first = validate_id_token(token, jwks, settings_override)
    assert first is not None

    # Second submission with the same jti is rejected.
    second = validate_id_token(token, jwks, settings_override)
    assert second is None


def test_no_jti_token_passes_through(rsa_keys, settings_override) -> None:
    """Token zonder jti-claim ondergaat geen replay-check (optionele claim per spec)."""
    private_jwk, jwks = rsa_keys
    claims = _base_claims()
    # No 'jti' claim - multiple calls must all succeed independently.
    token = _make_token(private_jwk, claims)
    result1 = validate_id_token(token, jwks, settings_override)
    result2 = validate_id_token(token, jwks, settings_override)
    assert result1 is not None
    assert result2 is not None


# ---------------------------------------------------------------------------
# Required claims: sub + exp
# ---------------------------------------------------------------------------


def test_sub_missing_rejected(rsa_keys, settings_override) -> None:
    """A token without sub cannot map to a user and is rejected."""
    private_jwk, jwks = rsa_keys
    claims = _base_claims()
    del claims["sub"]
    token = _make_token(private_jwk, claims)
    assert validate_id_token(token, jwks, settings_override) is None


def test_sub_empty_rejected(rsa_keys, settings_override) -> None:
    """An empty sub is treated as missing."""
    private_jwk, jwks = rsa_keys
    claims = _base_claims()
    claims["sub"] = ""
    token = _make_token(private_jwk, claims)
    assert validate_id_token(token, jwks, settings_override) is None


def test_exp_missing_rejected(rsa_keys, settings_override) -> None:
    """A token with no exp would be non-expiring; reject it explicitly."""
    private_jwk, jwks = rsa_keys
    claims = _base_claims()
    del claims["exp"]
    token = _make_token(private_jwk, claims)
    assert validate_id_token(token, jwks, settings_override) is None


# ---------------------------------------------------------------------------
# Algorithm allowlist + hostile-token handling (no 500 escape)
# ---------------------------------------------------------------------------


def test_unknown_kid_returns_none_not_raises(rsa_keys, settings_override) -> None:
    """A kid not in the JWKS makes authlib raise ValueError; must return None."""
    private_jwk, jwks = rsa_keys
    token_bytes = authlib_jwt.encode(
        {"alg": "RS256", "kid": "ghost-key"}, _base_claims(), private_jwk
    )
    token = token_bytes.decode() if isinstance(token_bytes, bytes) else token_bytes
    assert validate_id_token(token, jwks, settings_override) is None


def test_hs256_token_rejected(rsa_keys, settings_override) -> None:
    """A symmetric-algorithm token is rejected (asymmetric-only allowlist)."""
    import base64
    import hashlib
    import hmac
    import json

    _, jwks = rsa_keys

    def b64u(raw: bytes) -> str:
        return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()

    header = b64u(json.dumps({"alg": "HS256"}).encode())
    payload = b64u(json.dumps(_base_claims()).encode())
    sig = b64u(hmac.new(b"guessed-secret", f"{header}.{payload}".encode(), hashlib.sha256).digest())
    token = f"{header}.{payload}.{sig}"
    assert validate_id_token(token, jwks, settings_override) is None
