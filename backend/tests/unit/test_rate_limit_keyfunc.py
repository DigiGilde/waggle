"""Tests for the per-user rate-limit key_func in waggle.api.auth."""

from __future__ import annotations

from starlette.requests import Request

from waggle.api.auth import _user_or_ip_key
from waggle.auth import sign_session
from waggle.config import get_settings


def _req(cookie: str | None = None, ip: str = "9.9.9.9") -> Request:
    headers: list[tuple[bytes, bytes]] = []
    if cookie is not None:
        headers.append((b"cookie", f"waggle_session={cookie}".encode()))
    return Request({"type": "http", "headers": headers, "client": (ip, 0)})


def _sign(payload: dict) -> str:
    return sign_session(get_settings().secret_key.get_secret_value(), payload)


def test_keyfunc_valid_cookie_buckets_per_user() -> None:
    token = _sign({"user_id": "u-1", "oidc_session_id": "o-1"})
    assert _user_or_ip_key(_req(cookie=token)) == "user:u-1"


def test_keyfunc_synthetic_cookie_buckets_per_user() -> None:
    key = _user_or_ip_key(_req(cookie=_sign({"sub": "waggle-user"})))
    assert key.startswith("user:")


def test_keyfunc_distinct_users_get_distinct_buckets() -> None:
    # The isolation property itself (not just the prefix): two authenticated users
    # never map to the same bucket, so one cannot exhaust the other's budget.
    a = _user_or_ip_key(_req(cookie=_sign({"user_id": "u-1", "oidc_session_id": "o-1"})))
    b = _user_or_ip_key(_req(cookie=_sign({"user_id": "u-2", "oidc_session_id": "o-2"})))
    assert (a, b) == ("user:u-1", "user:u-2")
    assert a != b


def test_keyfunc_no_cookie_falls_back_to_ip() -> None:
    assert _user_or_ip_key(_req(cookie=None, ip="1.2.3.4")) == "1.2.3.4"


def test_keyfunc_invalid_cookie_falls_back_to_ip() -> None:
    assert _user_or_ip_key(_req(cookie="not-a-valid-token", ip="8.8.8.8")) == "8.8.8.8"


def test_keyfunc_valid_cookie_without_user_falls_back_to_ip() -> None:
    # A validly-signed cookie whose payload has no user_id and is not the
    # synthetic sub yields no per-user key, so it falls back to the IP.
    token = _sign({"foo": "bar"})
    assert _user_or_ip_key(_req(cookie=token, ip="7.7.7.7")) == "7.7.7.7"
