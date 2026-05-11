"""Unit tests for waggle.security helpers."""

import pytest

from waggle.security import validate_base_url_safe


@pytest.mark.parametrize(
    "bad_url",
    [
        "http://digilab.overheid.nl/chat/api/v4",  # http not allowed
        "https://127.0.0.1/chat/api/v4",  # loopback
        "https://localhost/chat/api/v4",  # loopback by name
        "https://10.0.0.1/chat/api/v4",  # RFC1918
        "https://192.168.1.1/chat/api/v4",  # RFC1918
        "https://169.254.169.254/metadata",  # link-local (cloud metadata)
    ],
)
def test_validate_base_url_safe_rejects_ssrf(bad_url: str) -> None:
    with pytest.raises(ValueError):
        validate_base_url_safe(bad_url)


@pytest.mark.parametrize("empty", [None, ""])
def test_validate_base_url_safe_passes_empty(empty: str | None) -> None:
    assert validate_base_url_safe(empty) is None


def test_validate_base_url_safe_accepts_public_https() -> None:
    url = "https://chat.example.com/api/v4"
    assert validate_base_url_safe(url) == url


def test_validate_base_url_safe_accepts_unresolvable_hostname() -> None:
    # Unresolvable hostnames are passed through; httpx will fail at request time.
    url = "https://does-not-resolve.example.invalid/api/v4"
    assert validate_base_url_safe(url) == url


def test_validate_base_url_safe_rejects_missing_hostname() -> None:
    with pytest.raises(ValueError):
        validate_base_url_safe("https:///path-only")
