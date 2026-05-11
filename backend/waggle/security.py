"""Security helpers shared between schemas, services, and middleware."""

from __future__ import annotations

import ipaddress
import socket
from urllib.parse import urlparse


def validate_base_url_safe(url: str | None) -> str | None:
    """Validate a Mattermost base_url against SSRF risks.

    Returns the URL unchanged if it passes, or None for empty input.
    Raises ValueError when the URL is unsafe: non-HTTPS scheme, missing
    hostname, or a hostname that resolves to a loopback / RFC1918 /
    link-local / multicast address.

    Hostnames that fail to resolve are accepted; httpx will surface the
    error at request time.
    """
    if url is None or url == "":
        return None
    parsed = urlparse(url)
    if parsed.scheme != "https":
        raise ValueError("base_url must be an HTTPS URL")
    if not parsed.hostname:
        raise ValueError("base_url is missing a hostname")

    try:
        addr = ipaddress.ip_address(socket.gethostbyname(parsed.hostname))
    except (OSError, ValueError):
        return url

    if addr.is_private or addr.is_loopback or addr.is_link_local or addr.is_multicast:
        raise ValueError("base_url must not point at an internal/private IP address")
    return url
