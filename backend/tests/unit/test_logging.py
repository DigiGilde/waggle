"""AVG/BIO: assert that secrets never reach log output."""

import logging

import pytest

from waggle.logging_config import RedactingFilter, configure_logging


@pytest.fixture
def captured_logger(caplog):
    """Logger with our RedactingFilter installed; emits to caplog."""
    configure_logging()
    logger = logging.getLogger("waggle.test_redaction")
    # Install the filter directly on this logger so it fires before caplog's
    # handler captures the record (root-level filters don't intercept caplog).
    redacting_filter = RedactingFilter()
    logger.addFilter(redacting_filter)
    yield logger
    logger.removeFilter(redacting_filter)


def test_authorization_header_redacted(captured_logger, caplog):
    with caplog.at_level(logging.INFO, logger="waggle.test_redaction"):
        captured_logger.info("Got request with Authorization: Bearer abc123def456")
    assert "abc123def456" not in caplog.text
    assert "REDACTED" in caplog.text


def test_cookie_value_redacted(captured_logger, caplog):
    with caplog.at_level(logging.INFO, logger="waggle.test_redaction"):
        captured_logger.info("Cookie: waggle_session=secret-cookie-value-here")
    assert "secret-cookie-value-here" not in caplog.text
    assert "REDACTED" in caplog.text


def test_token_assignment_redacted(captured_logger, caplog):
    with caplog.at_level(logging.INFO, logger="waggle.test_redaction"):
        captured_logger.info("token=plain-token-string-leaked here")
    assert "plain-token-string-leaked" not in caplog.text


def test_filter_swallows_exceptions_and_returns_true():
    """If `record.getMessage()` raises (e.g. format-arg mismatch), the filter
    must NOT crash the logging pipeline - it should swallow the exception and
    return True so the record still propagates. Covers the defensive
    try/except in `RedactingFilter.filter`."""
    redacting_filter = RedactingFilter()

    # %s with zero args is well-formed; force a TypeError by mismatching count.
    bad_record = logging.LogRecord(
        name="waggle.test",
        level=logging.INFO,
        pathname="",
        lineno=0,
        msg="%s and %s",
        args=("only-one",),
        exc_info=None,
    )
    # Sanity: getMessage() does indeed raise on this record.
    with pytest.raises(TypeError):
        bad_record.getMessage()

    # The filter must NOT raise, and must return True (record passes).
    assert redacting_filter.filter(bad_record) is True
