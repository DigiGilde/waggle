"""Unit tests for waggle.security helpers."""

import pytest

from waggle import security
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
        "https://240.0.0.1/chat/api/v4",  # reserved
        "https://0.0.0.0/chat/api/v4",  # unspecified
        "https://[::1]/chat/api/v4",  # v6 loopback
        "https://[fc00::1]/chat/api/v4",  # v6 unique-local
        "https://[fe80::1]/chat/api/v4",  # v6 link-local
        "https://[::]/chat/api/v4",  # v6 unspecified
        "https://[ff02::1]/chat/api/v4",  # v6 multicast
        "https://[::ffff:169.254.169.254]/meta",  # v4-mapped cloud metadata
        # _BLOCKED_NETWORKS: ranges ipaddress misses or only rejects by luck.
        "https://100.64.0.1/chat/api/v4",  # CGNAT (RFC 6598), lower edge
        "https://100.127.255.254/chat/api/v4",  # CGNAT, upper edge
        "https://[64:ff9b::a9fe:a9fe]/meta",  # NAT64 wrapping 169.254.169.254
        "https://[64:ff9b:1::a9fe:a9fe]/meta",  # NAT64 local-use prefix
        "https://[2002:a9fe:a9fe::1]/meta",  # 6to4 wrapping 169.254.169.254
        "https://[2001:0:c000:204::1]/chat",  # Teredo
    ],
)
def test_validate_base_url_safe_rejects_ssrf(bad_url: str) -> None:
    with pytest.raises(ValueError):
        validate_base_url_safe(bad_url)


@pytest.mark.parametrize(
    "good_url",
    [
        # 100.0.0.0/8 and 100.128.0.0/9 sit either side of CGNAT and are
        # ordinary public space; the block must not spill over.
        "https://100.63.255.255/chat/api/v4",
        "https://100.128.0.1/chat/api/v4",
        "https://[2606:4700:10::6814:179a]/chat",
    ],
)
def test_validate_base_url_safe_accepts_public_literals(good_url: str) -> None:
    assert validate_base_url_safe(good_url) == good_url


def test_blocked_networks_are_stated_and_not_inherited() -> None:
    """The four ranges are ours, not the standard library's. Three of them
    happen to be rejected by `ipaddress` today - NAT64 via ::/8 being
    reserved, 6to4 and Teredo via a 3.12.4 change to IPv6Address.is_private -
    and CGNAT is not rejected at all. Assert the membership directly so the
    list cannot be deleted on the grounds that the tests still pass."""
    import ipaddress

    from waggle.security import _BLOCKED_NETWORKS

    covered = ["100.64.0.1", "64:ff9b::1", "64:ff9b:1::1", "2002::1", "2001:0::1"]
    for raw in covered:
        addr = ipaddress.ip_address(raw)
        assert any(addr.version == net.version and addr in net for net in _BLOCKED_NETWORKS), raw


def test_validate_base_url_safe_rejects_a_name_resolving_to_a_private_v6(monkeypatch) -> None:
    """Every address behind a name is checked: a public A record does not
    excuse a private AAAA record."""
    monkeypatch.setattr(security, "_resolve_host", lambda host: ["93.184.216.34", "fd00::a"])
    with pytest.raises(ValueError):
        validate_base_url_safe("https://dual-stack.example.com/api/v4")


def test_validate_base_url_safe_accepts_a_public_dual_stack_name(monkeypatch) -> None:
    monkeypatch.setattr(
        security, "_resolve_host", lambda host: ["93.184.216.34", "2606:4700:10::6814:179a"]
    )
    url = "https://dual-stack.example.com/api/v4"
    assert validate_base_url_safe(url) == url


def test_a_scoped_link_local_answer_is_rejected(monkeypatch) -> None:
    """getaddrinfo hands scoped v6 literals back as "fe80::1%en0"."""
    monkeypatch.setattr(security, "_resolve_host", lambda host: ["fe80::1%en0"])
    with pytest.raises(ValueError):
        validate_base_url_safe("https://scoped.example.com/api/v4")


def test_a_scoped_public_answer_is_still_accepted(monkeypatch) -> None:
    """The scope must not cost a public address its answer. This is the half
    the rejection test cannot show: it stays green whatever the scope handling
    does, because fe80::1 is link-local with or without the "%en0"."""
    monkeypatch.setattr(security, "_resolve_host", lambda host: ["2606:4700:10::6814:179a%en0"])
    url = "https://scoped.example.com/api/v4"
    assert validate_base_url_safe(url) == url


def test_validate_base_url_safe_rejects_an_unparseable_address(monkeypatch) -> None:
    monkeypatch.setattr(security, "_resolve_host", lambda host: ["not-an-address"])
    with pytest.raises(ValueError):
        validate_base_url_safe("https://weird.example.com/api/v4")


def test_validate_base_url_safe_rejects_an_empty_resolution(monkeypatch) -> None:
    monkeypatch.setattr(security, "_resolve_host", lambda host: [])
    with pytest.raises(ValueError):
        validate_base_url_safe("https://empty.example.com/api/v4")


def test_resolve_host_reads_the_addresses_out_of_getaddrinfo() -> None:
    """`localhost` is the one name the suite resolves for real. The subset
    assertion alone is vacuously true on an empty result, which is exactly the
    bug it is meant to catch - so require a non-empty answer first."""
    resolved = security._resolve_host("localhost")
    assert resolved
    assert set(resolved) <= {"127.0.0.1", "::1"}


@pytest.mark.parametrize("empty", [None, ""])
def test_validate_base_url_safe_passes_empty(empty: str | None) -> None:
    assert validate_base_url_safe(empty) is None


def test_validate_base_url_safe_accepts_public_https() -> None:
    url = "https://chat.example.com/api/v4"
    assert validate_base_url_safe(url) == url


def test_validate_base_url_safe_rejects_unresolvable_hostname(monkeypatch) -> None:
    """A name we cannot classify is unsafe, not safe: without this the guard
    is bypassed by anything whose lookup fails."""
    import socket

    def _boom(*args, **kwargs):
        raise socket.gaierror("nodename nor servname provided")

    monkeypatch.setattr(security, "_getaddrinfo", _boom)
    with pytest.raises(ValueError):
        validate_base_url_safe("https://does-not-resolve.example.invalid/api/v4")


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
