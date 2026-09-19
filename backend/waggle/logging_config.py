"""Central logging: one pipeline for structlog, stdlib and uvicorn records.

structlog events are routed through the stdlib logging tree
(``structlog.stdlib.LoggerFactory``) and one root handler renders every
record - structlog events, modules on plain ``logging``, uvicorn, httpx -
via ``ProcessorFormatter``: JSON in production, console output in
development. Redaction runs once, inside the formatter chain, so every
record passes the same scrub regardless of origin.

Redaction is a best-effort safety net for known secret shapes; the primary
defense stays source-side (log ``str(exc)``, never raw payloads or headers).
"""

import logging
import logging.config
import re
import sys
import uuid

import structlog

from .config import get_settings

# Known secret shapes, bare and quoted/JSON-serialized alike.
_REDACT_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    # Authorization: Bearer x | "Authorization": "Bearer x" | {'authorization': 'Basic x'}
    (
        re.compile(r"""(authorization["']?\s*[=:]\s*["']?\s*\w+\s+)[^\s"']+""", re.IGNORECASE),
        r"\1REDACTED",
    ),
    # Cookie / Set-Cookie: the whole header value, so every pair is covered
    (
        re.compile(r"""((?:set-)?cookie["']?\s*[=:]\s*["']?)[^"'\n]+""", re.IGNORECASE),
        r"\1REDACTED",
    ),
    # token=x | "token": "x" | access_token: x | MMAUTHTOKEN=x. The prefix is
    # bounded: an unbounded [\w-]* backtracks quadratically on long word-runs
    # without "token" (attacker-reachable via the access-log request line).
    (
        re.compile(r"""([\w-]{0,64}token["']?\s*[=:]\s*["']?)[^\s"',}&;]+""", re.IGNORECASE),
        r"\1REDACTED",
    ),
    # OAuth query parameters in URLs and access-log request lines
    (
        re.compile(r"""([?&](?:code|state|session_state)=)[^&\s"']+""", re.IGNORECASE),
        r"\1REDACTED",
    ),
    # str(HTTPStatusError) carries the whole request URL, so Mattermost
    # channel, post and user ids. Backstop under the source-side sanitizing,
    # and the only guard on the rendered traceback - format_exc_info puts that
    # in the event dict before this processor runs.
    (
        re.compile(r"""(for url ['"])[^'"\s]+""", re.IGNORECASE),
        r"\1REDACTED",
    ),
]

# Event-dict keys whose string value is a secret by definition (no pattern
# match possible: the value alone carries no "token=" context).
_SENSITIVE_KEY = re.compile(
    r"(?:authorization|cookie|set-cookie|api[-_]?key"
    r"|[\w-]{0,64}(?:token|secret|password|passwd)[\w-]{0,16})$",
    re.IGNORECASE,
)


def _redact_text(text: str) -> str:
    for pattern, replacement in _REDACT_PATTERNS:
        text = pattern.sub(replacement, text)
    return text


def _redact_value(key: str, value: object) -> object:
    if isinstance(value, str):
        if _SENSITIVE_KEY.match(key):
            return "REDACTED"
        return _redact_text(value)
    if isinstance(value, dict):
        return {k: _redact_value(str(k), v) for k, v in value.items()}
    if isinstance(value, list | tuple):
        return [_redact_value(key, item) for item in value]
    return value


def redact_processor(
    _logger: structlog.typing.WrappedLogger,
    _method_name: str,
    event_dict: structlog.typing.EventDict,
) -> structlog.typing.EventDict:
    """Scrub secrets from every value, recursing into dicts and lists."""
    for key, value in event_dict.items():
        event_dict[key] = _redact_value(key, value)
    return event_dict


def _stringify_uuids(value: object) -> object:
    if isinstance(value, uuid.UUID):
        return str(value)
    return value


def stringify_uuids_processor(
    _logger: structlog.typing.WrappedLogger,
    _method_name: str,
    event_dict: structlog.typing.EventDict,
) -> structlog.typing.EventDict:
    """Render identifiers as the plain hyphenated form operators search for.

    Both renderers fall back to repr() for an unknown type, so a bare
    uuid.UUID reaches the log store as "UUID('...')" and every structured
    filter on that field silently stops matching.
    """
    for key, value in event_dict.items():
        event_dict[key] = _stringify_uuids(value)
    return event_dict


# Runs for structlog events (before wrap_for_formatter) and as the
# foreign_pre_chain for stdlib records, so both carry the same fields.
_shared_processors: list[structlog.typing.Processor] = [
    structlog.contextvars.merge_contextvars,
    structlog.stdlib.add_log_level,
    structlog.stdlib.add_logger_name,
    structlog.processors.TimeStamper(fmt="iso", utc=True),
    structlog.processors.StackInfoRenderer(),
    structlog.processors.format_exc_info,
    stringify_uuids_processor,
]


def configure_logging() -> None:
    settings = get_settings()
    level = logging.getLevelNamesMapping().get(settings.log_level.upper(), logging.INFO)

    renderer: structlog.typing.Processor
    if settings.environment == "production":
        renderer = structlog.processors.JSONRenderer()
    else:
        renderer = structlog.dev.ConsoleRenderer(colors=sys.stderr.isatty())

    structlog.configure(
        processors=[
            *_shared_processors,
            structlog.stdlib.ProcessorFormatter.wrap_for_formatter,
        ],
        logger_factory=structlog.stdlib.LoggerFactory(),
        wrapper_class=structlog.stdlib.BoundLogger,
        cache_logger_on_first_use=True,
    )

    logging.config.dictConfig(
        {
            "version": 1,
            "disable_existing_loggers": False,
            "formatters": {
                "structlog": {
                    "()": structlog.stdlib.ProcessorFormatter,
                    "processors": [
                        structlog.stdlib.ProcessorFormatter.remove_processors_meta,
                        redact_processor,
                        renderer,
                    ],
                    "foreign_pre_chain": _shared_processors,
                },
            },
            "handlers": {
                "default": {
                    "class": "logging.StreamHandler",
                    "stream": "ext://sys.stderr",
                    "formatter": "structlog",
                },
            },
            "root": {"handlers": ["default"], "level": level},
            # uvicorn's default config gives these loggers their own handlers
            # with propagate=False, which would bypass redaction entirely;
            # route them through the root handler instead.
            "loggers": {
                "uvicorn": {"handlers": [], "propagate": True},
                "uvicorn.error": {"handlers": [], "propagate": True},
                "uvicorn.access": {"handlers": [], "propagate": True},
                # httpx logs "HTTP Request: GET <full url>" at INFO, which puts
                # every Mattermost channel, post and user id in the pod log.
                "httpx": {"level": "WARNING"},
                "httpcore": {"level": "WARNING"},
            },
        }
    )
