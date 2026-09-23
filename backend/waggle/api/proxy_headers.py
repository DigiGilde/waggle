"""Client address and scheme from the proxies in front of the pod, by hop count.

Replaces uvicorn's `--forwarded-allow-ips`, which needs the proxies' source range.
The ZAD router appends one `X-Forwarded-For` and one `X-Forwarded-Proto` line
after whatever the client sent, so the entry `trusted_hops` from the right is
the one a proxy wrote. Everything to its left is the caller's to choose.
"""

import ipaddress

from starlette.types import ASGIApp, Receive, Scope, Send

_SCHEMES = {"http", "https"}


def _entries(scope: Scope, name: bytes) -> list[str]:
    joined = ",".join(value.decode("latin1") for key, value in scope["headers"] if key == name)
    return [entry.strip() for entry in joined.split(",") if entry.strip()]


class TrustedHopsMiddleware:
    def __init__(self, app: ASGIApp, *, trusted_hops: int) -> None:
        self.app = app
        self.trusted_hops = trusted_hops

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http" and self.trusted_hops > 0:
            self._rewrite(scope)
        await self.app(scope, receive, send)

    def _rewrite(self, scope: Scope) -> None:
        # Fewer entries than hops: the request skipped a proxy, so the socket
        # peer is the only address nobody could write.
        hosts = _entries(scope, b"x-forwarded-for")
        if len(hosts) >= self.trusted_hops:
            host = hosts[-self.trusted_hops]
            try:
                ipaddress.ip_address(host)
            except ValueError:
                pass
            else:
                scope["client"] = (host, 0)

        schemes = _entries(scope, b"x-forwarded-proto")
        if len(schemes) >= self.trusted_hops:
            scheme = schemes[-self.trusted_hops].lower()
            if scheme in _SCHEMES:
                scope["scheme"] = scheme
