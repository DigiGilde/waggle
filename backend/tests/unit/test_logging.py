"""AVG/BIO: assert that secrets never reach log output.

Everything goes through one pipeline (ProcessorFormatter on the root
handler), so these tests exercise the real production path: emit on a
logger, capture what the root handler writes, assert on the rendered line.
"""

import io
import logging
import time
import types
import uuid

import pytest
import structlog

from waggle.api.middleware import make_request_context_middleware
from waggle.config import get_settings
from waggle.logging_config import (
    _redact_text,
    configure_logging,
    redact_processor,
    stringify_uuids_processor,
)


@pytest.fixture
def pipeline_output():
    """Configure the real pipeline and capture what the root handler emits."""
    configure_logging()
    handler = logging.getLogger().handlers[0]
    stream = io.StringIO()
    old_stream = handler.setStream(stream)
    yield stream
    handler.setStream(old_stream)


# --- pattern layer -----------------------------------------------------------


@pytest.mark.parametrize(
    ("text", "secret"),
    [
        ("Got request with Authorization: Bearer abc123def456", "abc123def456"),
        ('{"Authorization": "Bearer abc123def456"}', "abc123def456"),
        ("<Request headers={'authorization': 'Basic dXNlcjpwdw=='}>", "dXNlcjpwdw"),
        ("Cookie: waggle_session=secret-one; MMAUTHTOKEN=secret-two", "secret-one"),
        ("Cookie: waggle_session=secret-one; MMAUTHTOKEN=secret-two", "secret-two"),
        ("Set-Cookie: waggle_session=secret-cookie; Path=/", "secret-cookie"),
        ("token=plain-token-string here", "plain-token-string"),
        ('{"token": "json-token-value"}', "json-token-value"),
        ("MMAUTHTOKEN=mm-session-secret", "mm-session-secret"),
        ("access_token: oauth-access-secret", "oauth-access-secret"),
        (
            "GET /api/auth/callback?code=auth-code-secret&state=state-secret HTTP/1.1",
            "auth-code-secret",
        ),
        (
            "GET /api/auth/callback?code=auth-code-secret&state=state-secret HTTP/1.1",
            "state-secret",
        ),
    ],
)
def test_redact_text_scrubs_known_secret_shapes(text, secret):
    result = _redact_text(text)
    assert secret not in result
    assert "REDACTED" in result


def test_redact_text_leaves_ordinary_text_alone():
    text = "sync ok: 12 cards, status_code=200, state machine idle"
    assert _redact_text(text) == text


def test_redact_text_is_not_quadratic_on_long_tokenless_lines():
    """Regression: an unbounded [\\w-]* prefix before "token" backtracked
    quadratically; a 100KB attacker-controlled request line took ~45s per
    record. The bounded prefix must stay in linear territory."""
    line = f'GET /{"a" * 100_000} HTTP/1.1'
    start = time.perf_counter()
    assert _redact_text(line) == line
    assert time.perf_counter() - start < 2.0


# --- processor layer ---------------------------------------------------------


def test_redact_processor_scrubs_sensitive_keys_and_nested_values():
    result = redact_processor(
        None,
        "info",
        {
            "event": "sync_failed",
            "error": "Authorization: Bearer leaked-token-xyz",
            "token": "bare-secret-value",
            "client_secret": "oidc-client-secret",
            "api_key": "key-secret-value",
            "secret_key": "hkdf-input-secret",
            "meta": {"response": {"mm_token": "nested-secret"}, "codes": [401, 403]},
            "headers": ["Cookie: a=cookie-secret", "Accept: json"],
        },
    )
    flat = str(result)
    assert "leaked-token-xyz" not in flat
    assert "bare-secret-value" not in flat
    assert "oidc-client-secret" not in flat
    assert "key-secret-value" not in flat
    assert "hkdf-input-secret" not in flat
    assert "nested-secret" not in flat
    assert "cookie-secret" not in flat
    assert result["meta"]["codes"] == [401, 403]


def test_redact_processor_leaves_non_string_fields_untouched():
    result = redact_processor(None, "info", {"event": "tick", "count": 5})
    assert result["count"] == 5


def test_stringify_uuids_processor_leaves_other_values_alone():
    result = stringify_uuids_processor(
        None,
        "info",
        {
            "event": "tick",
            "card_id": uuid.UUID("d0ab0645-b8b6-4bca-b237-c457415b9cb4"),
            "count": 5,
        },
    )
    assert result["card_id"] == "d0ab0645-b8b6-4bca-b237-c457415b9cb4"
    assert result["count"] == 5


# --- the real pipeline -------------------------------------------------------


def test_stdlib_info_level_reaches_output(pipeline_output):
    """INFO from the modules on plain logging (auth, middleware, oidc) must
    render: before the unification the root stayed at WARNING and these
    records were dropped before any handler."""
    logging.getLogger("waggle.api.me").info("info-level-marker token=info-secret")
    out = pipeline_output.getvalue()
    assert "info-level-marker" in out
    assert "info-secret" not in out


def test_stdlib_child_logger_is_redacted(pipeline_output):
    logging.getLogger("waggle.child_redaction_test").warning(
        "refresh failed: token=super-secret-value"
    )
    out = pipeline_output.getvalue()
    assert "super-secret-value" not in out
    assert "REDACTED" in out
    assert "waggle.child_redaction_test" in out


def test_structlog_logger_is_redacted_including_kwargs(pipeline_output):
    structlog.get_logger("waggle.structlog_redaction_test").warning(
        "mm_sync_failed", token="kwarg-secret", detail="Cookie: s=cookie-secret"
    )
    out = pipeline_output.getvalue()
    assert "kwarg-secret" not in out
    assert "cookie-secret" not in out
    assert "mm_sync_failed" in out
    # The kwargs themselves must survive redaction, not be dropped wholesale.
    assert "REDACTED" in out


def test_uvicorn_access_log_propagates_and_is_redacted(pipeline_output):
    access = logging.getLogger("uvicorn.access")
    assert access.handlers == []
    assert access.propagate is True
    access.warning(
        '203.0.113.7 - "GET /api/auth/callback?code=oidc-code-secret&state=st-secret '
        'HTTP/1.1" 302'
    )
    out = pipeline_output.getvalue()
    assert "oidc-code-secret" not in out
    assert "st-secret" not in out
    assert "code=REDACTED" in out


def test_stdlib_exception_traceback_is_redacted(pipeline_output):
    logger = logging.getLogger("waggle.exc_redaction_test")
    try:
        raise ValueError("boom with token=exc-secret-value")
    except ValueError:
        logger.exception("request failed")
    out = pipeline_output.getvalue()
    assert "Traceback" in out
    assert "exc-secret-value" not in out


def test_structlog_exception_traceback_is_redacted(pipeline_output):
    logger = structlog.get_logger("waggle.structlog_exc_test")
    try:
        raise ValueError("boom with token=structlog-exc-secret")
    except ValueError:
        logger.exception("request failed")
    out = pipeline_output.getvalue()
    assert "Traceback" in out
    assert "structlog-exc-secret" not in out


@pytest.mark.parametrize("environment", ["test", "production"])
def test_a_uuid_field_renders_as_a_plain_hyphenated_id(environment, monkeypatch):
    """An operator greps the log store for the id the UI shows them.

    structlog's JSON fallback is repr(), so an unconverted uuid.UUID renders as
    "UUID('...')" and every structured filter on that field stops matching.
    """
    monkeypatch.setenv("WAGGLE_ENVIRONMENT", environment)
    get_settings.cache_clear()
    try:
        configure_logging()
        handler = logging.getLogger().handlers[0]
        stream = io.StringIO()
        old_stream = handler.setStream(stream)
        try:
            structlog.get_logger("waggle.uuid_render_test").warning(
                "cleanup_tick_no_account",
                card_id=uuid.UUID("d0ab0645-b8b6-4bca-b237-c457415b9cb4"),
            )
        finally:
            handler.setStream(old_stream)
        out = stream.getvalue()
        assert "card_id" in out
        assert "d0ab0645-b8b6-4bca-b237-c457415b9cb4" in out
        assert "UUID(" not in out
    finally:
        monkeypatch.setenv("WAGGLE_ENVIRONMENT", "test")
        get_settings.cache_clear()
        configure_logging()


@pytest.mark.parametrize("environment", ["test", "production"])
def test_configure_logging_renders_in_both_environments(environment, monkeypatch):
    """Dev renders via ConsoleRenderer, prod as JSON - redaction in both."""
    monkeypatch.setenv("WAGGLE_ENVIRONMENT", environment)
    get_settings.cache_clear()
    try:
        configure_logging()
        handler = logging.getLogger().handlers[0]
        stream = io.StringIO()
        old_stream = handler.setStream(stream)
        try:
            logging.getLogger("waggle.env_render_test").warning("token=env-secret")
        finally:
            handler.setStream(old_stream)
        out = stream.getvalue()
        assert "env-secret" not in out
        if environment == "production":
            assert out.startswith("{")
    finally:
        monkeypatch.setenv("WAGGLE_ENVIRONMENT", "test")
        get_settings.cache_clear()
        configure_logging()


# --- level knob --------------------------------------------------------------


@pytest.mark.parametrize(
    ("configured", "expected"),
    [("DEBUG", logging.DEBUG), ("warning", logging.WARNING), ("BOGUS", logging.INFO)],
)
def test_log_level_env_knob(configured, expected, monkeypatch):
    monkeypatch.setenv("WAGGLE_LOG_LEVEL", configured)
    get_settings.cache_clear()
    try:
        configure_logging()
        assert logging.getLogger().level == expected
    finally:
        monkeypatch.delenv("WAGGLE_LOG_LEVEL")
        get_settings.cache_clear()
        configure_logging()


# --- request context ---------------------------------------------------------


async def test_request_context_middleware_binds_and_clears_request_id():
    middleware = make_request_context_middleware()
    request = types.SimpleNamespace(
        method="POST",
        url=types.SimpleNamespace(path="/api/cards"),
        cookies={},
        client=types.SimpleNamespace(host="203.0.113.7"),
    )
    seen: dict = {}

    async def call_next(_request):
        seen.update(structlog.contextvars.get_contextvars())
        return types.SimpleNamespace(status_code=200)

    result = await middleware(request, call_next)
    assert result.status_code == 200
    assert len(seen["request_id"]) == 12
    assert seen["method"] == "POST"
    assert seen["path"] == "/api/cards"
    # The pseudonymous origin BIO2 8.15.01 wants on every line of the request.
    assert len(seen["origin"]) == 32
    assert "203.0.113.7" not in seen["origin"]
    assert structlog.contextvars.get_contextvars() == {}


async def test_request_context_middleware_clears_on_exception():
    middleware = make_request_context_middleware()
    request = types.SimpleNamespace(
        method="GET", url=types.SimpleNamespace(path="/api/boom"), client=None
    )

    async def call_next(_request):
        raise RuntimeError("handler exploded")

    with pytest.raises(RuntimeError):
        await middleware(request, call_next)
    assert structlog.contextvars.get_contextvars() == {}
