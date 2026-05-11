"""Unit tests for sync_service helpers (no DB).

These complement `test_sync_error_sanitize.py` — same function, different
angle. Here we verify that the allowlist sanitizer drops detail for
arbitrary (unknown-shape) exceptions regardless of their content. The new
allowlist design intentionally ignores the old IPv4/IPv6/http/token
blacklist markers: any unknown-shape detail is discarded, so inputs that
used to be "clean enough to keep" are now also dropped to class name only.
"""

import pytest

from waggle.services.sync_service import _sanitize_error


class _FakeError(Exception):
    pass


@pytest.mark.parametrize(
    "detail",
    [
        "Connection refused to 10.0.0.5:6379",
        "timeout reaching 192.168.1.1",
        "169.254.169.254 is unreachable",
    ],
)
def test_sanitize_error_strips_ipv4(detail: str) -> None:
    err = _FakeError(detail)
    assert _sanitize_error(err) == "_FakeError"


@pytest.mark.parametrize(
    "detail",
    [
        "cannot reach [fe80::1]",
        "host 2001:db8::42 unreachable",
    ],
)
def test_sanitize_error_strips_ipv6(detail: str) -> None:
    err = _FakeError(detail)
    assert _sanitize_error(err) == "_FakeError"


def test_sanitize_error_drops_simple_message() -> None:
    # Under the allowlist, even a "clean" message on an unknown exception
    # type is reduced to just the class name — we only trust shapes we emit.
    err = _FakeError("simple error without sensitive bits")
    assert _sanitize_error(err) == "_FakeError"


def test_sanitize_error_strips_url_with_http() -> None:
    err = _FakeError("failed at http://example.com/path")
    assert _sanitize_error(err) == "_FakeError"


def test_sanitize_error_strips_token_mention() -> None:
    err = _FakeError("invalid token presented")
    assert _sanitize_error(err) == "_FakeError"


def test_sanitize_error_no_detail() -> None:
    err = _FakeError()
    assert _sanitize_error(err) == "_FakeError"
