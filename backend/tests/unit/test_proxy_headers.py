"""The client address comes from the entry the proxy wrote, never the caller's."""

import pytest
from httpx import ASGITransport, AsyncClient

from waggle.api.proxy_headers import TrustedHopsMiddleware
from waggle.config import get_settings
from waggle.main import create_app

ROUTER_POD = ("10.131.0.12", 40000)


async def _seen(trusted_hops: int, headers: list[tuple[bytes, bytes]], scope_type="http"):
    seen: dict = {}

    async def app(scope, receive, send):
        seen.update(client=scope.get("client"), scheme=scope.get("scheme"))

    scope = {"type": scope_type, "scheme": "http", "client": ROUTER_POD, "headers": headers}
    await TrustedHopsMiddleware(app, trusted_hops=trusted_hops)(scope, None, None)
    return seen


# What the ZAD router delivers: the client's lines first, its own appended last.
FORGED = [
    (b"x-forwarded-for", b"203.0.113.9"),
    (b"x-forwarded-proto", b"http"),
    (b"x-forwarded-for", b"147.181.15.230"),
    (b"x-forwarded-proto", b"https"),
]


async def test_one_hop_takes_the_routers_line_not_the_forged_one() -> None:
    assert await _seen(1, FORGED) == {"client": ("147.181.15.230", 0), "scheme": "https"}


async def test_a_forged_list_inside_one_line_stays_left_of_the_router() -> None:
    headers = [
        (b"x-forwarded-for", b"198.51.100.1, 198.51.100.2"),
        (b"x-forwarded-for", b"2001:db8::7"),
    ]
    assert (await _seen(1, headers))["client"] == ("2001:db8::7", 0)


async def test_two_hops_take_the_entry_the_outer_proxy_wrote() -> None:
    headers = [(b"x-forwarded-for", b"203.0.113.9, 147.181.15.230, 10.0.0.5")]
    assert (await _seen(2, headers))["client"] == ("147.181.15.230", 0)


async def test_zero_hops_ignores_the_headers() -> None:
    assert await _seen(0, FORGED) == {"client": ROUTER_POD, "scheme": "http"}


async def test_a_request_that_skipped_the_proxy_keeps_its_socket_peer() -> None:
    assert await _seen(1, []) == {"client": ROUTER_POD, "scheme": "http"}
    headers = [(b"x-forwarded-for", b"203.0.113.9")]
    assert (await _seen(2, headers))["client"] == ROUTER_POD


async def test_an_entry_that_is_not_an_address_is_not_taken() -> None:
    headers = [(b"x-forwarded-for", b"unknown"), (b"x-forwarded-proto", b"gopher")]
    assert await _seen(1, headers) == {"client": ROUTER_POD, "scheme": "http"}


async def test_empty_entries_do_not_count_as_hops() -> None:
    headers = [(b"x-forwarded-for", b"147.181.15.230, "), (b"x-forwarded-for", b"")]
    assert (await _seen(1, headers))["client"] == ("147.181.15.230", 0)


async def test_lifespan_passes_through_untouched() -> None:
    seen = await _seen(1, FORGED, scope_type="lifespan")
    assert seen == {"client": ROUTER_POD, "scheme": "http"}


@pytest.mark.parametrize(("hops", "expected"), [("1", "147.181.15.230"), ("0", "127.0.0.1")])
async def test_the_app_hashes_the_address_the_setting_selects(monkeypatch, hops, expected) -> None:
    monkeypatch.setenv("WAGGLE_TRUSTED_PROXY_HOPS", hops)
    get_settings.cache_clear()
    hashed: list[str] = []
    monkeypatch.setattr(
        "waggle.api.middleware._ip_hash",
        lambda request, _secret: hashed.append(request.client.host) or "x",
    )
    try:
        app = create_app(enable_lifespan=False)
        async with AsyncClient(
            transport=ASGITransport(app=app, client=("127.0.0.1", 123)), base_url="http://t"
        ) as client:
            await client.get(
                "/api/health",
                headers=[("x-forwarded-for", "203.0.113.9"), ("x-forwarded-for", "147.181.15.230")],
            )
    finally:
        get_settings.cache_clear()
    assert hashed == [expected]
