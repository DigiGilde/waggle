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


def validate_base_url_safe(url: str | None) -> str | None:
    """Validate a Mattermost base_url against SSRF risks.

    Returns the URL unchanged if it passes, or None for empty input.
    Raises ValueError when the URL is unsafe: non-HTTPS scheme, missing
    hostname, or a hostname that resolves to a loopback / RFC1918 /
    link-local / multicast address.

    Hostnames that fail to resolve are accepted; httpx will surface the
    error at request time.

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

    try:
        addr = ipaddress.ip_address(socket.gethostbyname(parsed.hostname))
    except (OSError, ValueError):
        return url

    if addr.is_private or addr.is_loopback or addr.is_link_local or addr.is_multicast:
        _log_refusal(parsed.hostname, "internal_address")
        raise ValueError("base_url must not point at an internal/private IP address")
    return url
