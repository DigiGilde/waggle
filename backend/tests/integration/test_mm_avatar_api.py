"""Extra coverage for waggle.api.mm_avatar.

Existing test_mm_file.py covers the inline/attachment policy, content-type
sanitization, and the placeholder-PNG fallback. This file fills the
remaining branches:

- _require_mm_account: no account, status != "ok", missing base_url, SSRF base_url
- _make_http_client: it is callable with a real httpx.AsyncClient (helper coverage)
- _sanitize_filename: empty, all-dots, control chars, oversized
- _extract_upstream_filename: filename*= form, plain filename=, missing header
- avatar route: invalid user_id (400), upstream 401, upstream 404, alphanumeric > 32
- file route: invalid file_id (400), upstream 401, upstream 404
"""

from __future__ import annotations

import os
import uuid
from collections.abc import Callable

import httpx
import pytest

from waggle.api import mm_avatar as mm_avatar_module
from waggle.api.mm_avatar import (
    _TRANSPARENT_PNG,
    _ascii_fallback_filename,
    _content_disposition,
    _extract_upstream_filename,
    _make_http_client,
    _require_mm_account,
    _sanitize_filename,
)
from waggle.config import get_settings
from waggle.crypto import encrypt_token
from waggle.integrations.mattermost import MattermostClient
from waggle.models import ConnectedAccount


async def _seed_mm_account(
    session,
    user_id: str,
    *,
    base_url: str | None = "https://chat.example.com",
    status: str = "ok",
    omit_base_url: bool = False,
) -> ConnectedAccount:
    secret = os.environ["WAGGLE_SECRET_KEY"]
    # base_url is now a NOT NULL column. An empty string still triggers the
    # "base_url missing" branch (the route does `if not base_url`), so legacy
    # rows that lacked a base_url map to "" here.
    stored_base_url = "" if omit_base_url or base_url is None else base_url
    account = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url=stored_base_url,
        token_encrypted=encrypt_token("placeholder-token-12345", secret),
        status=status,
        meta={"user_id": "u1"},
    )
    session.add(account)
    await session.flush()
    return account


def _patch_upstream(monkeypatch, handler: Callable[[httpx.Request], httpx.Response]) -> None:
    def _factory(base_url: str, token: str, timeout: float) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            base_url=base_url.rstrip("/"),
            headers={"Authorization": f"Bearer {token}"},
            timeout=timeout,
            transport=httpx.MockTransport(handler),
        )

    monkeypatch.setattr(mm_avatar_module, "_make_http_client", _factory)

    # The emoji routes go through MattermostClient, so the same handler serves those.
    def _mm_client(self, timeout: float = 30.0) -> httpx.AsyncClient:
        return _factory(self.base_url, self._token, timeout)

    monkeypatch.setattr(MattermostClient, "_client", _mm_client)


# ---------------------------------------------------------------------------
# _require_mm_account branches (lines 63-75)
# ---------------------------------------------------------------------------


async def test_avatar_returns_404_when_no_mm_account(logged_in_client) -> None:
    # account_id is required; an unknown id resolves to no account -> 404.
    r = await logged_in_client.get(f"/api/mm/avatar/u1?account_id={uuid.uuid4()}")
    assert r.status_code == 404
    assert r.json()["detail"] == "mattermost not linked"


async def test_avatar_returns_404_when_account_status_not_ok(
    logged_in_client, session, user_id
) -> None:
    acct = await _seed_mm_account(session, user_id, status="error")
    r = await logged_in_client.get(f"/api/mm/avatar/u1?account_id={acct.id}")
    assert r.status_code == 404


async def test_avatar_returns_500_when_base_url_missing(logged_in_client, session, user_id) -> None:
    """Account has no base_url -> 500 (line 68)."""
    acct = await _seed_mm_account(session, user_id, omit_base_url=True)
    r = await logged_in_client.get(f"/api/mm/avatar/u1?account_id={acct.id}")
    assert r.status_code == 500
    assert r.json()["detail"] == "base_url missing"


async def test_avatar_returns_500_when_base_url_unsafe_ssrf(
    logged_in_client, session, user_id
) -> None:
    """SSRF check raises ValueError -> 500 with redacted detail (lines 71-73).

    We seed with a base_url that passes db storage but fails validate_base_url_safe.
    Note: the schema would normally reject this on PUT, but legacy rows from
    older Waggle releases bypass that gate so this branch is still reachable.
    """
    acct = await _seed_mm_account(session, user_id, base_url="http://127.0.0.1/api/v4")
    r = await logged_in_client.get(f"/api/mm/avatar/u1?account_id={acct.id}")
    assert r.status_code == 500
    # Error detail must NOT leak the raw URL back to the client.
    assert "127.0.0.1" not in r.text
    assert r.json()["detail"] == "base_url invalid"


async def test_require_mm_account_returns_decrypted_token(session, user_id) -> None:
    """Direct call - covers the happy path of _require_mm_account, which
    also exercises the validate_base_url_safe success branch.
    """
    acct = await _seed_mm_account(session, user_id)
    base_url, token = await _require_mm_account(session, get_settings(), user_id, acct.id)
    # Stored clean; the proxy talks to <root>/api/v4.
    assert base_url == "https://chat.example.com/api/v4"
    assert token == "placeholder-token-12345"


# ---------------------------------------------------------------------------
# _make_http_client (line 80) - real factory call
# ---------------------------------------------------------------------------


async def test_make_http_client_returns_async_client_with_auth_header() -> None:
    client = _make_http_client("https://example.com/", "the-token", 5.0)
    try:
        assert isinstance(client, httpx.AsyncClient)
        # base_url has trailing slash stripped.
        assert str(client.base_url) == "https://example.com"
        assert client.headers["Authorization"] == "Bearer the-token"
    finally:
        await client.aclose()


# ---------------------------------------------------------------------------
# _sanitize_filename + _ascii_fallback_filename + _content_disposition helpers
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (None, "download"),
        ("", "download"),
        ("...", "download"),
        (".", "download"),
        ("..", "download"),
        ("normal.txt", "normal.txt"),
        ("a/b\\c", "a_b_c"),
        ("with\x00null", "withnull"),
    ],
)
def test_sanitize_filename_handles_edge_cases(raw, expected) -> None:
    assert _sanitize_filename(raw) == expected


def test_sanitize_filename_truncates_overlong_input() -> None:
    out = _sanitize_filename("x" * 1000)
    assert len(out) == 255
    assert out == "x" * 255


def test_ascii_fallback_filename_replaces_unsafe_chars() -> None:
    # quote/backslash/non-ascii get replaced.
    assert _ascii_fallback_filename('a"b\\c') == "a_b_c"
    assert _ascii_fallback_filename("naïve") == "na_ve"


def test_content_disposition_inline_for_image() -> None:
    out = _content_disposition("image/png", "anything.png")
    assert out.startswith("inline;")
    assert "anything.png" in out


def test_content_disposition_attachment_for_unknown_mime() -> None:
    cd = _content_disposition("application/zip", "file.zip")
    assert cd.startswith("attachment;")
    assert 'filename="file.zip"' in cd
    assert "filename*=UTF-8''file.zip" in cd


def test_extract_upstream_filename_prefers_rfc5987_form() -> None:
    headers = httpx.Headers(
        {
            "content-disposition": (
                "attachment; filename=\"ascii.txt\"; filename*=UTF-8''utf%C3%A9.txt"
            )
        }
    )
    # The RFC 5987 (filename*=) form wins.
    assert _extract_upstream_filename(headers) == "utfé.txt"


def test_extract_upstream_filename_quoted_form() -> None:
    headers = httpx.Headers({"content-disposition": 'attachment; filename="report.pdf"'})
    assert _extract_upstream_filename(headers) == "report.pdf"


def test_extract_upstream_filename_unquoted_form() -> None:
    headers = httpx.Headers({"content-disposition": "attachment; filename=plain.bin"})
    assert _extract_upstream_filename(headers) == "plain.bin"


def test_extract_upstream_filename_missing_header() -> None:
    headers = httpx.Headers({})
    assert _extract_upstream_filename(headers) is None


def test_extract_upstream_filename_unparsable_returns_none() -> None:
    headers = httpx.Headers({"content-disposition": "inline"})
    assert _extract_upstream_filename(headers) is None


# ---------------------------------------------------------------------------
# Avatar route: validation, upstream 401/404
# ---------------------------------------------------------------------------


async def test_avatar_rejects_non_alphanumeric_user_id(logged_in_client, session, user_id) -> None:
    acct = await _seed_mm_account(session, user_id)
    r = await logged_in_client.get(f"/api/mm/avatar/has-dash?account_id={acct.id}")
    assert r.status_code == 400
    assert r.json()["detail"] == "invalid user_id"


async def test_avatar_rejects_user_id_longer_than_32_chars(
    logged_in_client, session, user_id
) -> None:
    acct = await _seed_mm_account(session, user_id)
    long_id = "a" * 33
    r = await logged_in_client.get(f"/api/mm/avatar/{long_id}?account_id={acct.id}")
    assert r.status_code == 400


async def test_avatar_returns_401_when_upstream_token_invalid(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, content=b"")

    _patch_upstream(monkeypatch, handler)
    r = await logged_in_client.get(f"/api/mm/avatar/u1?account_id={acct.id}")
    assert r.status_code == 401
    assert r.json()["detail"] == "token invalid"


async def test_avatar_returns_404_when_upstream_user_not_found(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(404, content=b"")

    _patch_upstream(monkeypatch, handler)
    r = await logged_in_client.get(f"/api/mm/avatar/u1?account_id={acct.id}")
    assert r.status_code == 404
    assert r.json()["detail"] == "user not found"


async def test_avatar_returns_502_on_an_upstream_5xx(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """Mattermost failing is not our bug: 502, so the logs say who broke."""
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, content=b"upstream burned down")

    _patch_upstream(monkeypatch, handler)
    r = await logged_in_client.get(f"/api/mm/avatar/u1?account_id={acct.id}")
    assert r.status_code == 502
    # nldd-avatar falls back to the initials on any image error, so an error
    # status is the right answer here - not a placeholder image, which would
    # load successfully and paint an empty circle instead.
    assert b"upstream burned down" not in r.content


async def test_avatar_returns_502_when_the_server_is_unreachable(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("no route to host")

    _patch_upstream(monkeypatch, handler)
    r = await logged_in_client.get(f"/api/mm/avatar/u1?account_id={acct.id}")
    assert r.status_code == 502


async def test_avatar_gives_a_decorative_image_a_short_timeout(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """An avatar may not hold a worker for as long as a file download does."""
    acct = await _seed_mm_account(session, user_id)
    seen: list[float] = []

    def _factory(base_url: str, token: str, timeout: float) -> httpx.AsyncClient:
        seen.append(timeout)
        return httpx.AsyncClient(
            base_url=base_url.rstrip("/"),
            transport=httpx.MockTransport(
                lambda request: httpx.Response(
                    200, content=b"x", headers={"content-type": "image/png"}
                )
            ),
        )

    monkeypatch.setattr(mm_avatar_module, "_make_http_client", _factory)
    r = await logged_in_client.get(f"/api/mm/avatar/u1?account_id={acct.id}")
    assert r.status_code == 200
    assert seen == [3.0]


async def test_avatar_returns_502_when_something_other_than_mattermost_answers(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """A 200 carrying HTML is an SSO wall or a gateway page, not an avatar:
    Mattermost's own handler sets image/png unconditionally. Answering 502 gets
    the reader initials from nldd-avatar and puts the event in the log, where a
    placeholder image and a 200 left nothing to find.
    """
    acct = await _seed_mm_account(session, user_id)
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        return httpx.Response(
            200,
            content=b"<html>Please sign in</html>",
            headers={"content-type": "text/html"},
        )

    _patch_upstream(monkeypatch, handler)

    first = await logged_in_client.get(f"/api/mm/avatar/u1?account_id={acct.id}")
    assert first.status_code == 502
    assert b"sign in" not in first.content

    # The wall is in front of the whole server, so the next author costs nothing.
    second = await logged_in_client.get(f"/api/mm/avatar/u2?account_id={acct.id}")
    assert second.status_code == 502
    assert len(calls) == 1, f"expected one upstream call, got {calls}"


# ---------------------------------------------------------------------------
# Negative cache: one failing server must not cost one call per author
# ---------------------------------------------------------------------------


async def test_a_failing_server_is_not_called_again_for_every_avatar(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """A page with N authors made N upstream calls, each able to hang for the
    full timeout. After the first failure the rest answer without a call."""
    acct = await _seed_mm_account(session, user_id)
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        return httpx.Response(503, content=b"")

    _patch_upstream(monkeypatch, handler)

    first = await logged_in_client.get(f"/api/mm/avatar/u1?account_id={acct.id}")
    second = await logged_in_client.get(f"/api/mm/avatar/u2?account_id={acct.id}")
    third = await logged_in_client.get(f"/api/mm/avatar/u3?account_id={acct.id}")

    assert [first.status_code, second.status_code, third.status_code] == [502, 502, 502]
    assert len(calls) == 1, f"expected one upstream call, got {calls}"


async def test_the_failure_is_remembered_per_server_not_globally(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    failing = await _seed_mm_account(session, user_id)
    healthy = await _seed_mm_account(session, user_id, base_url="https://other.example.org/api/v4")
    await session.commit()

    def handler(request: httpx.Request) -> httpx.Response:
        if "other.example.org" in str(request.url):
            return httpx.Response(200, content=b"png", headers={"content-type": "image/png"})
        return httpx.Response(503, content=b"")

    _patch_upstream(monkeypatch, handler)

    assert (
        await logged_in_client.get(f"/api/mm/avatar/u1?account_id={failing.id}")
    ).status_code == 502
    ok = await logged_in_client.get(f"/api/mm/avatar/u1?account_id={healthy.id}")
    assert ok.status_code == 200


async def test_the_remembered_outage_expires_so_a_recovered_server_is_tried_again(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)
    calls: list[str] = []
    recovered = {"yet": False}

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        if recovered["yet"]:
            return httpx.Response(200, content=b"png", headers={"content-type": "image/png"})
        return httpx.Response(503, content=b"")

    _patch_upstream(monkeypatch, handler)
    monkeypatch.setattr(mm_avatar_module, "_SERVER_FAILURE_TTL_SECONDS", 0.0)

    assert (
        await logged_in_client.get(f"/api/mm/avatar/u1?account_id={acct.id}")
    ).status_code == 502
    recovered["yet"] = True
    assert (
        await logged_in_client.get(f"/api/mm/avatar/u2?account_id={acct.id}")
    ).status_code == 200
    assert len(calls) == 2


async def test_a_403_is_not_remembered_as_a_server_outage(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """Only a 5xx says the server is in trouble. A permission problem on one
    avatar may not silence every other one for a minute."""
    acct = await _seed_mm_account(session, user_id)
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        return httpx.Response(403, content=b"")

    _patch_upstream(monkeypatch, handler)

    assert (
        await logged_in_client.get(f"/api/mm/avatar/u1?account_id={acct.id}")
    ).status_code == 502
    assert (
        await logged_in_client.get(f"/api/mm/avatar/u2?account_id={acct.id}")
    ).status_code == 502
    assert len(calls) == 2, "a 403 was cached as an outage"


async def test_a_bad_token_is_not_remembered_as_a_server_outage(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """401 is about this account's token and 404 about one user; neither says
    the server is down, so neither may silence the next request."""
    acct = await _seed_mm_account(session, user_id)
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        return httpx.Response(401 if len(calls) == 1 else 404, content=b"")

    _patch_upstream(monkeypatch, handler)

    assert (
        await logged_in_client.get(f"/api/mm/avatar/u1?account_id={acct.id}")
    ).status_code == 401
    assert (
        await logged_in_client.get(f"/api/mm/avatar/u2?account_id={acct.id}")
    ).status_code == 404
    assert len(calls) == 2


# ---------------------------------------------------------------------------
# File route: validation, upstream 401/404
# ---------------------------------------------------------------------------


async def test_file_rejects_invalid_file_id(logged_in_client, session, user_id) -> None:
    acct = await _seed_mm_account(session, user_id)
    r = await logged_in_client.get(f"/api/mm/file/has-dash?account_id={acct.id}")
    assert r.status_code == 400
    assert r.json()["detail"] == "invalid file_id"


async def test_file_rejects_file_id_longer_than_32_chars(
    logged_in_client, session, user_id
) -> None:
    acct = await _seed_mm_account(session, user_id)
    long_id = "a" * 33
    r = await logged_in_client.get(f"/api/mm/file/{long_id}?account_id={acct.id}")
    assert r.status_code == 400


async def test_file_returns_401_when_upstream_token_invalid(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, content=b"")

    _patch_upstream(monkeypatch, handler)
    r = await logged_in_client.get(f"/api/mm/file/abc123?account_id={acct.id}")
    assert r.status_code == 401


async def test_file_returns_404_when_upstream_file_not_found(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(404, content=b"")

    _patch_upstream(monkeypatch, handler)
    r = await logged_in_client.get(f"/api/mm/file/abc123?account_id={acct.id}")
    assert r.status_code == 404


async def test_file_uses_upstream_default_octet_stream_when_no_content_type(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """Upstream omits Content-Type -> we default to application/octet-stream and
    treat it as a download. Covers the non-inline branch with no upstream filename.
    """
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        # No content-type header at all -> default applies.
        return httpx.Response(200, content=b"binary")

    _patch_upstream(monkeypatch, handler)
    r = await logged_in_client.get(f"/api/mm/file/abc123?account_id={acct.id}")
    assert r.status_code == 200
    assert r.headers["content-type"] == "application/octet-stream"
    cd = r.headers["content-disposition"]
    # No upstream filename -> sanitize falls back to "download".
    assert cd.startswith("attachment;")
    assert "download" in cd


# ---------------------------------------------------------------------------
# Avatar cache-busting query param `?v=` (issue #139)
# ---------------------------------------------------------------------------


async def test_avatar_accepts_valid_version_param(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """A valid integer `?v=` is accepted; upstream call is unchanged (no `v`)."""
    acct = await _seed_mm_account(session, user_id)
    captured: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        return httpx.Response(200, content=b"img", headers={"content-type": "image/png"})

    _patch_upstream(monkeypatch, handler)
    r = await logged_in_client.get(f"/api/mm/avatar/u1?v=1700000000000&account_id={acct.id}")
    assert r.status_code == 200
    # `v` is never forwarded upstream.
    assert "v=" not in captured["url"]
    assert captured["url"].endswith("/users/u1/image")
    assert r.headers["cache-control"] == "private, max-age=86400"


async def test_avatar_rejects_non_numeric_version(logged_in_client, session, user_id) -> None:
    acct = await _seed_mm_account(session, user_id)
    r = await logged_in_client.get(f"/api/mm/avatar/u1?v=abc&account_id={acct.id}")
    assert r.status_code == 400
    assert r.json()["detail"] == "invalid v"


async def test_avatar_rejects_overlong_version(logged_in_client, session, user_id) -> None:
    acct = await _seed_mm_account(session, user_id)
    r = await logged_in_client.get(f"/api/mm/avatar/u1?v={'9' * 17}&account_id={acct.id}")
    assert r.status_code == 400
    assert r.json()["detail"] == "invalid v"


async def test_avatar_rejects_negative_version(logged_in_client, session, user_id) -> None:
    acct = await _seed_mm_account(session, user_id)
    r = await logged_in_client.get(f"/api/mm/avatar/u1?v=-1&account_id={acct.id}")
    assert r.status_code == 400


async def test_avatar_empty_version_param_is_not_rejected(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """Records synced before the version field make the frontend send `?v=`
    (empty). That must behave like an absent `v` (200, no cache-buster), not
    a 400 -> otherwise the UI falls back to initials for existing records."""
    acct = await _seed_mm_account(session, user_id)
    captured: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        return httpx.Response(200, content=b"img", headers={"content-type": "image/png"})

    _patch_upstream(monkeypatch, handler)
    r = await logged_in_client.get(f"/api/mm/avatar/u1?account_id={acct.id}&v=")
    assert r.status_code == 200
    assert "v=" not in captured["url"]
    assert captured["url"].endswith("/users/u1/image")


async def test_avatar_without_version_still_works(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """Backwards-compat: no `?v=` behaves exactly as before."""
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=b"img", headers={"content-type": "image/png"})

    _patch_upstream(monkeypatch, handler)
    r = await logged_in_client.get(f"/api/mm/avatar/u1?account_id={acct.id}")
    assert r.status_code == 200


# ---------------------------------------------------------------------------
# Custom emoji proxy route
# ---------------------------------------------------------------------------

_TEST_EMOJI_ID = "abcdefghijklmnopqrstuvwxyz"
_TEST_PNG_BYTES = bytes.fromhex(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4"
    "890000000d49444154789c63000100000005000100"
    "0d0a2db40000000049454e44ae426082"
)


async def test_custom_emoji_image_returns_bytes(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path.endswith("/emoji/name/partyparrot"):
            return httpx.Response(200, json={"id": _TEST_EMOJI_ID, "name": "partyparrot"})
        if path.endswith(f"/emoji/{_TEST_EMOJI_ID}/image"):
            return httpx.Response(
                200, content=_TEST_PNG_BYTES, headers={"content-type": "image/png"}
            )
        return httpx.Response(404, content=b"")

    _patch_upstream(monkeypatch, handler)
    r = await logged_in_client.get(f"/api/mm/emoji/name/partyparrot?account_id={acct.id}")
    assert r.status_code == 200
    assert r.content == _TEST_PNG_BYTES
    cc = r.headers["cache-control"]
    assert "private" in cc
    assert "max-age=604800" in cc


async def test_custom_emoji_invalid_name_400(logged_in_client, session, user_id) -> None:
    acct = await _seed_mm_account(session, user_id)
    # Dot is outside [A-Za-z0-9_+-], so the regex rejects it.
    r = await logged_in_client.get(f"/api/mm/emoji/name/bad.name?account_id={acct.id}")
    assert r.status_code == 400
    assert r.json()["detail"] == "invalid emoji name"


async def test_custom_emoji_unknown_name_404(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(404, content=b"")

    _patch_upstream(monkeypatch, handler)
    r = await logged_in_client.get(f"/api/mm/emoji/name/nope?account_id={acct.id}")
    assert r.status_code == 404
    assert r.json()["detail"] == "emoji not found"


async def test_custom_emoji_upstream_401(logged_in_client, session, user_id, monkeypatch) -> None:
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        if "/emoji/name/" in request.url.path:
            return httpx.Response(401, content=b"")
        return httpx.Response(404, content=b"")

    _patch_upstream(monkeypatch, handler)
    r = await logged_in_client.get(f"/api/mm/emoji/name/secret?account_id={acct.id}")
    assert r.status_code == 401
    assert r.json()["detail"] == "token invalid"


async def test_custom_emoji_bad_mime_returns_placeholder(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path.endswith("/emoji/name/weirdmoji"):
            return httpx.Response(200, json={"id": _TEST_EMOJI_ID, "name": "weirdmoji"})
        if path.endswith(f"/emoji/{_TEST_EMOJI_ID}/image"):
            return httpx.Response(
                200,
                content=b"<html>not an image</html>",
                headers={"content-type": "text/html"},
            )
        return httpx.Response(404, content=b"")

    _patch_upstream(monkeypatch, handler)
    r = await logged_in_client.get(f"/api/mm/emoji/name/weirdmoji?account_id={acct.id}")
    assert r.status_code == 200
    assert r.content == _TRANSPARENT_PNG
    assert "max-age=60" in r.headers["cache-control"]


async def test_custom_emoji_non_json_meta_404(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """Hop-1 returns 200 with a non-JSON body -> 404 (no unhandled 500)."""
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200, content=b"<html>not json</html>", headers={"content-type": "text/html"}
        )

    _patch_upstream(monkeypatch, handler)
    r = await logged_in_client.get(f"/api/mm/emoji/name/partyparrot?account_id={acct.id}")
    assert r.status_code == 404
    assert r.json()["detail"] == "emoji not found"


async def test_custom_emoji_missing_id_404(logged_in_client, session, user_id, monkeypatch) -> None:
    """Hop-1 JSON without a usable id -> 404."""
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"name": "partyparrot"})

    _patch_upstream(monkeypatch, handler)
    r = await logged_in_client.get(f"/api/mm/emoji/name/partyparrot?account_id={acct.id}")
    assert r.status_code == 404
    assert r.json()["detail"] == "emoji not found"


async def test_custom_emoji_image_hop_401(logged_in_client, session, user_id, monkeypatch) -> None:
    """Hop-2 (image) 401 -> 401."""
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path.endswith("/emoji/name/partyparrot"):
            return httpx.Response(200, json={"id": _TEST_EMOJI_ID, "name": "partyparrot"})
        return httpx.Response(401, content=b"")

    _patch_upstream(monkeypatch, handler)
    r = await logged_in_client.get(f"/api/mm/emoji/name/partyparrot?account_id={acct.id}")
    assert r.status_code == 401
    assert r.json()["detail"] == "token invalid"


async def test_custom_emoji_image_hop_404(logged_in_client, session, user_id, monkeypatch) -> None:
    """Hop-2 (image) 404 -> 404."""
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path.endswith("/emoji/name/partyparrot"):
            return httpx.Response(200, json={"id": _TEST_EMOJI_ID, "name": "partyparrot"})
        return httpx.Response(404, content=b"")

    _patch_upstream(monkeypatch, handler)
    r = await logged_in_client.get(f"/api/mm/emoji/name/partyparrot?account_id={acct.id}")
    assert r.status_code == 404
    assert r.json()["detail"] == "emoji not found"


# ---------------------------------------------------------------------------
# team image: the avatar route's shape, plus a membership check in front of it
# ---------------------------------------------------------------------------

TEAM_MINE = "team" + "0" * 22
TEAM_THEIRS = "other" + "0" * 21


def _patch_teams(monkeypatch, team_ids: list[str]) -> None:
    """The membership check the route runs before it spends a token."""
    from waggle.integrations import mattermost as mm
    from waggle.integrations.mattermost import MMTeam

    async def list_my_teams(self, ttl: float = 300.0) -> list[MMTeam]:
        return [MMTeam(id=t, name=t, display_name=t) for t in team_ids]

    monkeypatch.setattr(mm.MattermostClient, "list_my_teams", list_my_teams)


async def test_team_image_returns_the_bytes_with_a_private_day_cache(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)
    captured: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        return httpx.Response(200, content=b"png", headers={"content-type": "image/png"})

    _patch_teams(monkeypatch, [TEAM_MINE])
    _patch_upstream(monkeypatch, handler)
    r = await logged_in_client.get(f"/api/mm/team-image/{TEAM_MINE}?account_id={acct.id}")
    assert r.status_code == 200
    assert r.content == b"png"
    assert captured["url"].endswith(f"/teams/{TEAM_MINE}/image")
    assert r.headers["cache-control"] == "private, max-age=86400"


async def test_team_image_refuses_a_team_the_caller_is_not_in(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """404, never 403, and no upstream call: the image of a team you are not in
    is not yours to see, and confirming it exists is itself the leak."""
    acct = await _seed_mm_account(session, user_id)
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        return httpx.Response(200, content=b"png", headers={"content-type": "image/png"})

    _patch_teams(monkeypatch, [TEAM_MINE])
    _patch_upstream(monkeypatch, handler)
    r = await logged_in_client.get(f"/api/mm/team-image/{TEAM_THEIRS}?account_id={acct.id}")
    assert r.status_code == 404
    assert r.json()["detail"] == "team not found"
    assert calls == []


async def test_team_image_rejects_a_malformed_team_id(logged_in_client, session, user_id) -> None:
    acct = await _seed_mm_account(session, user_id)
    r = await logged_in_client.get(f"/api/mm/team-image/{'a' * 33}?account_id={acct.id}")
    assert r.status_code == 422


async def test_team_image_returns_404_when_no_mm_account(logged_in_client) -> None:
    r = await logged_in_client.get(f"/api/mm/team-image/{TEAM_MINE}?account_id={uuid.uuid4()}")
    assert r.status_code == 404


async def test_team_image_404s_for_a_team_without_an_icon(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """The normal case, not an error: Mattermost generates no default team icon.
    It has to stay an error STATUS - a placeholder image would load, and
    nldd-avatar only falls back to initials when its src fails."""
    acct = await _seed_mm_account(session, user_id)
    _patch_teams(monkeypatch, [TEAM_MINE])
    _patch_upstream(monkeypatch, lambda request: httpx.Response(404, content=b""))
    r = await logged_in_client.get(f"/api/mm/team-image/{TEAM_MINE}?account_id={acct.id}")
    assert r.status_code == 404
    assert r.json()["detail"] == "team image not found"
    assert not r.headers["content-type"].startswith("image/")


async def test_team_image_returns_401_when_upstream_token_invalid(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)
    _patch_teams(monkeypatch, [TEAM_MINE])
    _patch_upstream(monkeypatch, lambda request: httpx.Response(401, content=b""))
    r = await logged_in_client.get(f"/api/mm/team-image/{TEAM_MINE}?account_id={acct.id}")
    assert r.status_code == 401
    assert r.json()["detail"] == "token invalid"


async def test_team_image_returns_502_on_an_upstream_5xx_and_remembers_the_outage(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        return httpx.Response(500, content=b"upstream burned down")

    _patch_teams(monkeypatch, [TEAM_MINE, TEAM_THEIRS])
    _patch_upstream(monkeypatch, handler)
    first = await logged_in_client.get(f"/api/mm/team-image/{TEAM_MINE}?account_id={acct.id}")
    assert first.status_code == 502
    assert b"upstream burned down" not in first.content

    # The remembered outage answers the next one without an upstream call.
    second = await logged_in_client.get(f"/api/mm/team-image/{TEAM_THEIRS}?account_id={acct.id}")
    assert second.status_code == 502
    assert second.json()["detail"] == "mattermost unreachable"
    assert len(calls) == 1


async def test_team_image_returns_502_when_the_server_is_unreachable(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("no route to host")

    _patch_teams(monkeypatch, [TEAM_MINE])
    _patch_upstream(monkeypatch, handler)
    r = await logged_in_client.get(f"/api/mm/team-image/{TEAM_MINE}?account_id={acct.id}")
    assert r.status_code == 502
    assert r.json()["detail"] == "mattermost unreachable"


async def test_a_team_image_4xx_does_not_mark_the_whole_server_as_failing(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """A 403 is about this one request, not about the server. Tripping the
    breaker on it would make every later avatar on that host fail for a minute,
    for every user of it."""
    from waggle.api.mm_avatar import _FAILING_SERVERS

    acct = await _seed_mm_account(session, user_id)
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(403, json={"message": "no"})

    _patch_teams(monkeypatch, [TEAM_MINE])
    _patch_upstream(monkeypatch, handler)
    _FAILING_SERVERS.clear()

    r = await logged_in_client.get(f"/api/mm/team-image/{TEAM_MINE}?account_id={acct.id}")
    assert r.status_code == 502
    assert not _FAILING_SERVERS

    # The next request still reaches Mattermost rather than being short-circuited.
    r2 = await logged_in_client.get(f"/api/mm/team-image/{TEAM_MINE}?account_id={acct.id}")
    assert r2.status_code == 502
    assert calls == 2


async def test_team_image_returns_502_when_something_other_than_mattermost_answers(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """A login wall answers 200 with HTML. Serving those bytes on would render
    as a broken disc rather than as the team's initials."""
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200, content=b"<html>Please sign in</html>", headers={"content-type": "text/html"}
        )

    _patch_teams(monkeypatch, [TEAM_MINE])
    _patch_upstream(monkeypatch, handler)
    r = await logged_in_client.get(f"/api/mm/team-image/{TEAM_MINE}?account_id={acct.id}")
    assert r.status_code == 502
    assert r.json()["detail"] == "mattermost error"
