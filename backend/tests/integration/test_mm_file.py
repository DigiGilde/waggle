"""Integration tests for mm_file proxy endpoint (Content-Disposition policy)."""

from __future__ import annotations

import os
from collections.abc import Callable

import httpx
import pytest

from waggle.api import mm_avatar as mm_avatar_module
from waggle.crypto import encrypt_token
from waggle.models import ConnectedAccount


async def _seed_mm_account(session, user_id: str) -> ConnectedAccount:
    secret = os.environ["WAGGLE_SECRET_KEY"]
    account = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url="https://chat.example.com",
        token_encrypted=encrypt_token("placeholder-token-12345", secret),
        status="ok",
        meta={"user_id": "u1"},
    )
    session.add(account)
    await session.flush()
    return account


def _patch_upstream(monkeypatch, handler: Callable[[httpx.Request], httpx.Response]) -> None:
    """Replace mm_avatar._make_http_client so upstream calls go to a MockTransport."""

    def _factory(base_url: str, token: str, timeout: float) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            base_url=base_url.rstrip("/"),
            headers={"Authorization": f"Bearer {token}"},
            timeout=timeout,
            transport=httpx.MockTransport(handler),
        )

    monkeypatch.setattr(mm_avatar_module, "_make_http_client", _factory)


async def test_mm_file_inline_for_png(logged_in_client, session, user_id, monkeypatch) -> None:
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            content=b"\x89PNG\r\n\x1a\n",
            headers={
                "content-type": "image/png",
                "content-disposition": 'attachment; filename="pic.png"',
            },
        )

    _patch_upstream(monkeypatch, handler)

    r = await logged_in_client.get(f"/api/mm/file/abc123?account_id={acct.id}")
    assert r.status_code == 200, r.text
    assert r.headers["content-type"] == "image/png"
    # Inline, but the filename rides along so the browser viewer shows it.
    cd = r.headers["content-disposition"]
    assert cd.startswith("inline;")
    assert "pic.png" in cd


async def test_mm_file_attachment_for_docx(logged_in_client, session, user_id, monkeypatch) -> None:
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            content=b"PK\x03\x04",
            headers={
                "content-type": (
                    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                ),
                "content-disposition": 'attachment; filename="report.docx"',
            },
        )

    _patch_upstream(monkeypatch, handler)

    r = await logged_in_client.get(f"/api/mm/file/abc123?account_id={acct.id}")
    assert r.status_code == 200
    cd = r.headers["content-disposition"]
    assert cd.startswith("attachment;")
    assert 'filename="report.docx"' in cd
    assert "filename*=UTF-8''report.docx" in cd


async def test_mm_file_attachment_for_svg(logged_in_client, session, user_id, monkeypatch) -> None:
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            content=b"<svg xmlns='http://www.w3.org/2000/svg'/>",
            headers={
                "content-type": "image/svg+xml",
                "content-disposition": 'attachment; filename="logo.svg"',
            },
        )

    _patch_upstream(monkeypatch, handler)

    r = await logged_in_client.get(f"/api/mm/file/abc123?account_id={acct.id}")
    assert r.status_code == 200
    cd = r.headers["content-disposition"]
    assert cd.startswith("attachment;")
    assert "logo.svg" in cd


async def test_mm_file_html_served_as_attachment(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            content=b"<script>alert(1)</script>",
            headers={
                "content-type": "text/html",
                "content-disposition": 'attachment; filename="page.html"',
            },
        )

    _patch_upstream(monkeypatch, handler)

    r = await logged_in_client.get(f"/api/mm/file/abc123?account_id={acct.id}")
    assert r.status_code == 200
    cd = r.headers["content-disposition"]
    assert cd.startswith("attachment;")
    assert "page.html" in cd
    # nosniff + attachment disposition prevent the browser from rendering it.
    assert r.headers["x-content-type-options"] == "nosniff"


async def test_mm_file_filename_sanitization(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            content=b"PK",
            headers={
                "content-type": "application/zip",
                "content-disposition": 'attachment; filename="../../etc/passwd"',
            },
        )

    _patch_upstream(monkeypatch, handler)

    r = await logged_in_client.get(f"/api/mm/file/abc123?account_id={acct.id}")
    assert r.status_code == 200
    cd = r.headers["content-disposition"]
    assert "../" not in cd
    assert "..\\" not in cd
    # Sanitized form: slashes replaced, no traversal sequences.
    assert ".._.._etc_passwd" in cd


async def test_mm_file_video_inline_by_default(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            content=b"\x00\x00\x00\x18ftypmp42",
            headers={"content-type": "video/mp4", "accept-ranges": "bytes"},
        )

    _patch_upstream(monkeypatch, handler)

    r = await logged_in_client.get(f"/api/mm/file/abc123?account_id={acct.id}")
    assert r.status_code == 200
    assert r.headers["content-type"] == "video/mp4"
    # Video plays inline; the download button uses ?disposition=attachment.
    assert r.headers["content-disposition"] == "inline"


async def test_mm_file_range_request_relays_206(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)
    seen: dict[str, str] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["range"] = request.headers.get("range", "")
        return httpx.Response(
            206,
            content=b"partial",
            headers={
                "content-type": "video/mp4",
                "content-range": "bytes 0-6/100",
                "accept-ranges": "bytes",
            },
        )

    _patch_upstream(monkeypatch, handler)

    r = await logged_in_client.get(
        f"/api/mm/file/abc123?account_id={acct.id}",
        headers={"Range": "bytes=0-6"},
    )
    assert r.status_code == 206
    # The client's Range header is forwarded upstream.
    assert seen["range"] == "bytes=0-6"
    assert r.headers["content-range"] == "bytes 0-6/100"
    assert r.headers["accept-ranges"] == "bytes"
    assert r.content == b"partial"


async def test_mm_file_disposition_attachment_override(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            content=b"\x89PNG\r\n\x1a\n",
            headers={
                "content-type": "image/png",
                "content-disposition": 'attachment; filename="pic.png"',
            },
        )

    _patch_upstream(monkeypatch, handler)

    # Even an inline-safe PNG downloads when the UI asks for it.
    r = await logged_in_client.get(
        f"/api/mm/file/abc123?account_id={acct.id}&disposition=attachment"
    )
    assert r.status_code == 200
    cd = r.headers["content-disposition"]
    assert cd.startswith("attachment;")
    assert "pic.png" in cd


async def test_mm_file_preview_html_sandboxed(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            content=b"<html><body><script>1</script></body></html>",
            headers={
                "content-type": "text/html",
                "content-disposition": 'attachment; filename="report.html"',
            },
        )

    _patch_upstream(monkeypatch, handler)

    r = await logged_in_client.get(f"/api/mm/file/abc123?account_id={acct.id}&preview=html")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/html")
    assert r.headers["content-disposition"] == "inline"
    assert r.headers["x-content-type-options"] == "nosniff"
    csp = r.headers["content-security-policy"]
    assert "default-src 'none'" in csp
    assert "script-src 'unsafe-inline'" in csp
    # CSP sandbox makes even a direct top-level navigation an opaque origin.
    assert "sandbox allow-scripts" in csp
    # No exfiltration channel: connect-src falls under default-src 'none'.
    assert "connect-src" not in csp or "connect-src 'none'" in csp
    # Must be framable by our own app (the middleware would otherwise set DENY,
    # which would block the same-origin sandboxed preview iframe).
    assert r.headers.get("x-frame-options") == "SAMEORIGIN"
    assert "frame-ancestors 'self'" in csp


async def test_mm_file_inline_image_keeps_short_cache(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200, content=b"\x89PNG\r\n\x1a\n", headers={"content-type": "image/png"}
        )

    _patch_upstream(monkeypatch, handler)

    r = await logged_in_client.get(f"/api/mm/file/abc123?account_id={acct.id}")
    assert r.status_code == 200
    assert r.headers["cache-control"] == "private, max-age=3600"


async def test_mm_file_pdf_is_not_cacheable(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=b"%PDF-1.4", headers={"content-type": "application/pdf"})

    _patch_upstream(monkeypatch, handler)

    r = await logged_in_client.get(f"/api/mm/file/abc123?account_id={acct.id}")
    assert r.status_code == 200
    assert r.headers["cache-control"] == "no-store"


async def test_mm_file_video_is_not_cacheable(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200, content=b"\x00\x00\x00\x18ftypmp42", headers={"content-type": "video/mp4"}
        )

    _patch_upstream(monkeypatch, handler)

    r = await logged_in_client.get(f"/api/mm/file/abc123?account_id={acct.id}")
    assert r.status_code == 200
    assert r.headers["cache-control"] == "no-store"


async def test_mm_file_html_preview_is_not_cacheable(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=b"<html></html>", headers={"content-type": "text/html"})

    _patch_upstream(monkeypatch, handler)

    r = await logged_in_client.get(f"/api/mm/file/abc123?account_id={acct.id}&preview=html")
    assert r.status_code == 200
    assert r.headers["cache-control"] == "no-store"


async def test_mm_file_forced_download_is_not_cacheable(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200, content=b"\x89PNG\r\n\x1a\n", headers={"content-type": "image/png"}
        )

    _patch_upstream(monkeypatch, handler)

    r = await logged_in_client.get(
        f"/api/mm/file/abc123?account_id={acct.id}&disposition=attachment"
    )
    assert r.status_code == 200
    assert r.headers["cache-control"] == "no-store"


async def test_mm_file_named_route_serves_same_bytes(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        # The trailing display name must NOT leak into the upstream call.
        assert request.url.path.endswith("/files/abc123")
        assert "notulen" not in request.url.path
        return httpx.Response(200, content=b"%PDF-1.4", headers={"content-type": "application/pdf"})

    _patch_upstream(monkeypatch, handler)

    r = await logged_in_client.get(f"/api/mm/file/abc123/notulen.pdf?account_id={acct.id}")
    assert r.status_code == 200
    assert r.headers["content-type"] == "application/pdf"
    assert r.content == b"%PDF-1.4"


async def test_mm_file_raises_for_other_upstream_errors(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, content=b"upstream burned down")

    _patch_upstream(monkeypatch, handler)
    with pytest.raises(httpx.HTTPStatusError):
        await logged_in_client.get(f"/api/mm/file/abc123?account_id={acct.id}")


async def test_mm_avatar_passes_png(logged_in_client, session, user_id, monkeypatch) -> None:
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            content=b"\x89PNG\r\n\x1a\n",
            headers={"content-type": "image/png"},
        )

    _patch_upstream(monkeypatch, handler)

    r = await logged_in_client.get(f"/api/mm/avatar/u1?account_id={acct.id}")
    assert r.status_code == 200
    assert r.headers["content-type"] == "image/png"
    assert r.content == b"\x89PNG\r\n\x1a\n"


async def test_mm_avatar_replaces_svg_with_placeholder(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            content=b"<svg/>",
            headers={"content-type": "image/svg+xml"},
        )

    _patch_upstream(monkeypatch, handler)

    r = await logged_in_client.get(f"/api/mm/avatar/u1?account_id={acct.id}")
    assert r.status_code == 200
    assert r.headers["content-type"] == "image/png"
    # Short cache for placeholder so the browser retries soon.
    assert "max-age=60" in r.headers["cache-control"]
    # Content is the transparent PNG, not the SVG bytes we returned.
    assert r.content.startswith(b"\x89PNG")
