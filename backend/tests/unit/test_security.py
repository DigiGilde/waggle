"""Unit tests for waggle.security helpers."""

import pytest

from waggle.security import mm_api_base_url, normalize_mm_base_url, validate_base_url_safe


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


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        # Stored as the clean server root: https assumed, /api/vN stripped.
        ("digilab.overheid.nl/chat", "https://digilab.overheid.nl/chat"),
        ("https://digilab.overheid.nl/chat", "https://digilab.overheid.nl/chat"),
        ("https://digilab.overheid.nl/chat/", "https://digilab.overheid.nl/chat"),
        ("https://digilab.overheid.nl/chat/api/v4", "https://digilab.overheid.nl/chat"),
        ("  https://digilab.overheid.nl/chat/api/v4/  ", "https://digilab.overheid.nl/chat"),
        ("http://localhost:18065/api/v4", "http://localhost:18065"),
    ],
)
def test_normalize_mm_base_url(raw: str, expected: str) -> None:
    assert normalize_mm_base_url(raw) == expected


@pytest.mark.parametrize(
    ("base", "expected"),
    [
        ("https://digilab.overheid.nl/chat", "https://digilab.overheid.nl/chat/api/v4"),
        ("https://digilab.overheid.nl/chat/", "https://digilab.overheid.nl/chat/api/v4"),
        # Idempotent / legacy rows that still store the full API path.
        ("https://digilab.overheid.nl/chat/api/v4", "https://digilab.overheid.nl/chat/api/v4"),
        ("http://localhost:18065", "http://localhost:18065/api/v4"),
    ],
)
def test_mm_api_base_url(base: str, expected: str) -> None:
    assert mm_api_base_url(base) == expected


def test_account_create_normalizes_base_url() -> None:
    from waggle.schemas.account import AccountCreate

    m = AccountCreate(token="abcdefghij12345", base_url="chat.example.com/mm")
    assert m.base_url == "https://chat.example.com/mm"
    # Empty / absent base_url stays None (endpoint falls back to the default).
    assert AccountCreate(token="abcdefghij12345", base_url="").base_url is None
    assert AccountCreate(token="abcdefghij12345").base_url is None


def test_account_update_normalizes_base_url() -> None:
    from waggle.schemas.account import AccountUpdate

    m = AccountUpdate(base_url="chat.example.com/mm")
    assert m.base_url == "https://chat.example.com/mm"
    assert AccountUpdate(base_url="").base_url is None
    assert AccountUpdate(label="x").base_url is None


def test_validate_base_url_safe_dev_relaxation(monkeypatch) -> None:
    """With the preview-only flag on, http + loopback/private are accepted
    (so a local fake-Mattermost can be connected), but a hostname is still
    required. The flag is hard-vetoed in production by create_app()."""
    from waggle.config import get_settings

    monkeypatch.setenv("WAGGLE_DEV_ALLOW_INSECURE_BASE_URL", "1")
    get_settings.cache_clear()
    try:
        assert (
            validate_base_url_safe("http://localhost:18065/api/v4")
            == "http://localhost:18065/api/v4"
        )
        assert validate_base_url_safe("https://127.0.0.1/api/v4") == "https://127.0.0.1/api/v4"
        with pytest.raises(ValueError):
            validate_base_url_safe("http:///no-host")
    finally:
        monkeypatch.delenv("WAGGLE_DEV_ALLOW_INSECURE_BASE_URL", raising=False)
        get_settings.cache_clear()
