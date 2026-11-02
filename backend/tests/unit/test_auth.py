"""Tests for auth helpers."""

import time

import pytest

from waggle.auth import (
    ExpiredSessionError,
    InvalidSessionError,
    sign_session,
    verify_session,
)


def test_sign_and_verify_session(secret_key_bytes: bytes) -> None:
    payload = {"sub": "waggle-user"}
    token = sign_session(secret_key_bytes, payload)
    decoded = verify_session(secret_key_bytes, token, max_age=60)
    assert decoded == payload


def test_verify_expired_session_raises(monkeypatch, secret_key_bytes: bytes) -> None:
    """Simulate the passage of time via monkeypatched time.time to keep the test fast."""
    import itsdangerous.timed as itd_timed

    token = sign_session(secret_key_bytes, {"sub": "x"})
    real_time = time.time()

    class FakeTime:
        @staticmethod
        def time() -> float:
            return real_time + 3600

    monkeypatch.setattr(itd_timed, "time", FakeTime)
    with pytest.raises(ExpiredSessionError):
        verify_session(secret_key_bytes, token, max_age=10)


def test_verify_tampered_session_raises(secret_key_bytes: bytes) -> None:
    token = sign_session(secret_key_bytes, {"sub": "x"})
    # Corrupt the payload portion.
    parts = token.split(".")
    parts[0] = "tampered"
    tampered = ".".join(parts)
    with pytest.raises(InvalidSessionError):
        verify_session(secret_key_bytes, tampered, max_age=60)


def test_verify_with_wrong_key_raises(secret_key_bytes: bytes) -> None:
    token = sign_session(secret_key_bytes, {"sub": "x"})
    other = b"Zm9v" * 16
    with pytest.raises(InvalidSessionError):
        verify_session(other, token, max_age=60)


def test_legacy_secret_allows_verification_during_rotation(
    secret_key_bytes: bytes,
) -> None:
    """Cookie-signing rotation: a token signed with the *old* key must still
    verify when the new key is primary and the old key is passed as legacy.
    Mirrors the WAGGLE_SECRET_KEY_LEGACY production flow."""
    legacy_key = secret_key_bytes
    new_key = b"Zm9v" * 16  # different 64-byte key

    # Sign with the legacy key (pre-rotation state).
    legacy_token = sign_session(legacy_key, {"sub": "rotating-user"})

    # Verify with the new key + legacy key (rotation window).
    decoded = verify_session(new_key, legacy_token, max_age=60, secret_legacy=legacy_key)
    assert decoded == {"sub": "rotating-user"}

    # Sanity: verifying without legacy key should fail.
    with pytest.raises(InvalidSessionError):
        verify_session(new_key, legacy_token, max_age=60)


def test_rotation_window_signs_with_the_new_key(secret_key_bytes: bytes) -> None:
    """A cookie re-signed during the rotation window must still verify once
    WAGGLE_SECRET_KEY_LEGACY is removed, so it is signed with the new key."""
    legacy_key = secret_key_bytes
    new_key = b"Zm9v" * 16  # different 64-byte key

    token = sign_session(new_key, {"sub": "rotating-user"}, secret_legacy=legacy_key)

    assert verify_session(new_key, token, max_age=60) == {"sub": "rotating-user"}
    with pytest.raises(InvalidSessionError):
        verify_session(legacy_key, token, max_age=60)
