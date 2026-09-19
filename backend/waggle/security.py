"""Security helpers shared between schemas, services, and middleware."""

from __future__ import annotations

import ipaddress
import re
import socket
from urllib.parse import urlparse

from .security_events import log_security_event

_API_SUFFIX_RE = re.compile(r"/api/v\d+/?$")


def normalize_mm_base_url(raw: str) -> str:
    """Normalise a user-typed server URL to the clean server root we store.

    Accepts `digilab.overheid.nl/chat`, `https://digilab.overheid.nl/chat/`,
    or the full `.../chat/api/v4` and always yields
    `https://digilab.overheid.nl/chat` (https assumed when no scheme; any
    trailing `/api/vN` stripped). The `/api/v4` path is re-added only when a
    request is actually made - see `mm_api_base_url`. Idempotent.
    """
    s = raw.strip()
    if "://" not in s:
        s = f"https://{s}"
    s = _API_SUFFIX_RE.sub("", s)
    return s.rstrip("/")


def mm_api_base_url(base_url: str) -> str:
    """The httpx base for the MM v4 API: the stored server root + /api/v4.

    Idempotent and tolerant of legacy rows that still store the full
    `.../api/v4` (so nothing breaks pre-migration of stored values)."""
    s = base_url.rstrip("/")
    if _API_SUFFIX_RE.search(s):
        return s
    return f"{s}/api/v4"


def _log_refusal(host: str | None, reason: str) -> None:
    log_security_event("ssrf_blocked", obj=host or "unknown", result="refused", reason=reason)


# Seam for the tests: the suite fakes DNS here rather than reaching the network.
_getaddrinfo = socket.getaddrinfo


def _resolve_host(hostname: str) -> list[str]:
    """Every address `hostname` resolves to, both families. Raises OSError
    when the name does not resolve."""
    infos = _getaddrinfo(hostname, None, type=socket.SOCK_STREAM)
    return [str(info[4][0]) for info in infos]


def _host_addresses(hostname: str) -> list[ipaddress.IPv4Address | ipaddress.IPv6Address]:
    """The addresses a URL host denotes: itself when it is an IP literal,
    otherwise everything DNS hands back. Raises ValueError when nothing
    usable comes out, so an unresolvable host is unsafe rather than allowed."""
    try:
        return [ipaddress.ip_address(hostname)]
    except ValueError:
        pass
    try:
        resolved = _resolve_host(hostname)
    except OSError as exc:
        _log_refusal(hostname, "unresolvable_host")
        raise ValueError("base_url hostname does not resolve") from exc
    addresses = []
    for raw in resolved:
        # Scoped v6 literals ("fe80::1%en0") need no stripping: ipaddress
        # parses and classifies them itself. A malformed one raises, which is
        # the fail-closed direction.
        try:
            addresses.append(ipaddress.ip_address(raw))
        except ValueError:
            _log_refusal(hostname, "unusable_address")
            raise ValueError("base_url hostname resolved to an unusable address") from None
    if not addresses:
        _log_refusal(hostname, "unresolvable_host")
        raise ValueError("base_url hostname does not resolve")
    return addresses


# Ranges the `ipaddress` predicates below miss outright or reject only by
# accident, so name them rather than depend on whichever CPython we run on.
_BLOCKED_NETWORKS = (
    # Carrier-grade NAT (RFC 6598): not private per `ipaddress`, and on
    # managed Kubernetes it is the neighbouring workload's address space.
    ipaddress.ip_network("100.64.0.0/10"),
    # NAT64 (RFC 6052 well-known, RFC 8215 local-use): the low 32 bits are an
    # IPv4 address the network translates back, private ones included.
    ipaddress.ip_network("64:ff9b::/96"),
    ipaddress.ip_network("64:ff9b:1::/48"),
    # 6to4 (RFC 3056) and Teredo (RFC 4380) wrap an IPv4 address the same way.
    ipaddress.ip_network("2002::/16"),
    ipaddress.ip_network("2001::/32"),
)


def _unsafe_reason(addr: ipaddress.IPv4Address | ipaddress.IPv6Address) -> str | None:
    """Why `addr` is not a public unicast address, or None when it is.

    An IPv4-mapped v6 address is judged on the v4 address it carries:
    `::ffff:169.254.169.254` is the cloud metadata service, not a public host.
    """
    if isinstance(addr, ipaddress.IPv6Address) and addr.ipv4_mapped is not None:
        addr = addr.ipv4_mapped
    if any(addr.version == net.version and addr in net for net in _BLOCKED_NETWORKS):
        return "blocked_network"
    if (
        addr.is_private
        or addr.is_loopback
        or addr.is_link_local
        or addr.is_multicast
        or addr.is_reserved
        or addr.is_unspecified
    ):
        return "internal_address"
    return None


def validate_base_url_safe(url: str | None) -> str | None:
    """Validate a Mattermost base_url against SSRF risks.

    Returns the URL unchanged if it passes, or None for empty input.
    Raises ValueError when the URL is unsafe: non-HTTPS scheme, missing
    hostname, a hostname that does not resolve, or a host of either family
    that denotes a loopback / private / link-local / multicast / reserved
    address or one of `_BLOCKED_NETWORKS`. Every address behind a name is
    checked, not only the first.

    Resolve-then-connect: httpx resolves again when it dials, so a DNS
    rebinding race remains open. Closing it needs address pinning on the
    transport.

    Refusals are logged, never audited: this also runs per request on a stored
    URL, so rows would be unbounded. The host is logged, the URL is not.
    """
    if url is None or url == "":
        return None
    parsed = urlparse(url)

    # Preview-only escape hatch: connect a local fake-Mattermost (http on
    # localhost) through the normal flow. create_app() fail-fasts on this
    # flag in production, so prod always takes the strict path below.
    from .config import get_settings

    if get_settings().dev_allow_insecure_base_url:
        if not parsed.hostname:
            _log_refusal(None, "no_hostname")
            raise ValueError("base_url is missing a hostname")
        return url

    if parsed.scheme != "https":
        _log_refusal(parsed.hostname, "scheme_not_https")
        raise ValueError("base_url must be an HTTPS URL")
    if not parsed.hostname:
        _log_refusal(None, "no_hostname")
        raise ValueError("base_url is missing a hostname")

    for addr in _host_addresses(parsed.hostname):
        reason = _unsafe_reason(addr)
        if reason is not None:
            _log_refusal(parsed.hostname, reason)
            raise ValueError("base_url must not point at an internal/private IP address")
    return url
