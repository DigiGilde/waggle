"""Structlog configuration: JSON in prod, human-readable in dev."""

import logging
import re
import sys

import structlog

from .config import get_settings

# Patterns that may carry secrets in log messages. Each tuple is (pattern, replacement).
_REDACT_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    # Authorization: Bearer <token> / Authorization: Basic <credentials>
    (re.compile(r"(Authorization:\s*\S+\s+)\S+", re.IGNORECASE), r"\1REDACTED"),
    # Cookie: name=value (any cookie value)
    (re.compile(r"(Cookie:[^=]+=)\S+", re.IGNORECASE), r"\1REDACTED"),
    # Set-Cookie: name=value (any set-cookie value)
    (re.compile(r"(Set-Cookie:[^=]+=)\S+", re.IGNORECASE), r"\1REDACTED"),
    # token=value or token: value (standalone token assignment/label)
    (re.compile(r"(token\s*[=:]\s*)\S+", re.IGNORECASE), r"\1REDACTED"),
]


class RedactingFilter(logging.Filter):
    """Remove PII/secrets from log records before they reach any handler."""

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            msg = record.getMessage()
            for pattern, replacement in _REDACT_PATTERNS:
                msg = pattern.sub(replacement, msg)
            # Replace the formatted message so all handlers see the redacted version.
            record.msg = msg
            record.args = ()
        except Exception:  # noqa: BLE001, S110
            pass  # Never suppress a log record due to filter errors.
        return True


def configure_logging() -> None:
    settings = get_settings()
    shared_processors: list = [
        structlog.contextvars.merge_contextvars,
        structlog.processors.add_log_level,
        structlog.processors.TimeStamper(fmt="iso", utc=True),
        structlog.processors.StackInfoRenderer(),
    ]

    if settings.environment == "production":
        processors = [
            *shared_processors,
            structlog.processors.format_exc_info,
            structlog.processors.JSONRenderer(),
        ]
    else:
        processors = [
            *shared_processors,
            structlog.dev.ConsoleRenderer(colors=sys.stderr.isatty()),
        ]

    structlog.configure(
        processors=processors,
        wrapper_class=structlog.make_filtering_bound_logger(logging.INFO),
        context_class=dict,
        logger_factory=structlog.PrintLoggerFactory(),
    )

    # Install RedactingFilter on the root logger so all child loggers inherit it.
    # Guard against duplicate additions when configure_logging() is called multiple times.
    root = logging.getLogger()
    if not any(isinstance(f, RedactingFilter) for f in root.filters):
        root.addFilter(RedactingFilter())
