"""Unit tests for the allowlist-shaped `_sanitize_error` in sync_service.

The sanitizer guards `card.cleanup_last_error`: the stored string ends up in
the API response, so it must not leak arbitrary exception content. Paired
with `backend/waggle/integrations/mattermost.py`, which only emits curated
"<op> failed: HTTP <status>" shapes for the four mutating call-sites.
"""

from waggle.integrations.mattermost import MattermostError
from waggle.services.sync_service import _sanitize_error


def test_sanitize_mattermost_error_allowed_shape():
    err = MattermostError("upload failed: HTTP 500")
    assert _sanitize_error(err) == "upload failed: HTTP 500"


def test_sanitize_mattermost_error_suspicious_payload_dropped():
    err = MattermostError('upload failed: 500 {"secret":"abc"}')
    assert _sanitize_error(err) == "MattermostError"


def test_sanitize_unknown_exception_returns_class_name_only():
    err = RuntimeError("token=sk-xxxx leaked")
    assert _sanitize_error(err) == "RuntimeError"


def test_sanitize_httpx_like_with_status():
    class FakeResp:
        status_code = 503

    class FakeError(Exception):
        response = FakeResp()

    assert _sanitize_error(FakeError("boom")) == "FakeError: HTTP 503"
