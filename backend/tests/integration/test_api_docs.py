"""The API reference: reachable under /api, renderable under the response CSP."""

import pytest

from waggle.api.docs import REDOC_JS_URL


@pytest.mark.asyncio
async def test_openapi_document_is_served_under_api(client):
    r = await client.get("/api/openapi.json")
    assert r.status_code == 200
    assert r.json()["info"]["title"] == "Waggle"


@pytest.mark.asyncio
async def test_root_docs_paths_are_gone(client):
    # Nothing answers at the root: the ingress routes only /api here, so a
    # reference there would be unreachable on a deployment. /api/redoc is gone
    # too - the one reference lives at the name people guess.
    for path in ("/openapi.json", "/redoc", "/docs", "/api/redoc"):
        assert (await client.get(path)).status_code == 404, path


@pytest.mark.asyncio
async def test_redoc_page_loads_its_bundle_same_origin(client):
    r = await client.get("/api/docs")
    assert r.status_code == 200
    body = r.text
    # A same-origin script and no CDN: that is what makes `script-src 'self'` hold.
    assert f'<script src="{REDOC_JS_URL}">' in body
    assert "cdn.jsdelivr.net" not in body
    assert "fonts.googleapis.com" not in body
    assert '<redoc spec-url="/api/openapi.json">' in body


@pytest.mark.asyncio
async def test_redoc_page_csp_allows_only_the_search_worker(client):
    csp = (await client.get("/api/docs")).headers["content-security-policy"]
    assert "script-src 'self'" in csp
    # The one directive the app-wide policy does not carry; ReDoc's search index
    # is built in a worker created from a blob URL.
    assert "worker-src blob:" in csp


@pytest.mark.asyncio
async def test_health_is_absent_from_the_document(client):
    paths = (await client.get("/api/openapi.json")).json()["paths"]
    # Health belongs to the load balancer, and no client types against its shape.
    assert "/api/health" not in paths
    # Hidden, not removed.
    assert (await client.get("/api/health")).status_code in (200, 503)
    # Config stays in: its shape is one a client reads, so hiding it would send
    # the two types it publishes back to being written by hand.
    assert "/api/config" in paths
