"""Security events: what becomes an audit row, and what stays a log line.

Refusals a caller can produce at will - a rejected Origin, a rate-limit hit, a
stale cookie, an SSRF-blocked URL - are log-only: a row per refusal would buy
a flood the unbounded writes on a tenant table that the rate limiter denies.
A row goes to what is bounded by something other than the caller's patience,
and where even that is thin (a failed login) `audit_throttle` caps it.
"""

import time
from dataclasses import dataclass

import structlog

log = structlog.get_logger("waggle.security")

AUDIT_THROTTLE_WINDOW_SECONDS = 300.0
_MAX_TRACKED = 2048


@dataclass
class _Window:
    """What happened for one key since the row that opened this window."""

    row_at: float
    suppressed: int = 0


@dataclass(frozen=True, slots=True)
class AuditThrottleDecision:
    """Whether to write a row, and how many occurrences it stands for.

    The count is per process: a restart or a second replica counts its own. It
    is an order of magnitude, never a total.
    """

    audit: bool
    occurrences: int


_last_audited: dict[str, _Window] = {}


def log_security_event(
    action: str,
    *,
    obj: str,
    result: str,
    reason: str | None = None,
    actor: str | None = None,
    **extra: object,
) -> None:
    """One WARNING line; timestamp and `origin` come from the log pipeline."""
    log.warning(action, object=obj, result=result, reason=reason, actor=actor, **extra)


def audit_throttle(
    key: str,
    *,
    window_seconds: float = AUDIT_THROTTLE_WINDOW_SECONDS,
) -> AuditThrottleDecision:
    """Audit at most once per key per window (default 5 minutes).

    Every occurrence is still logged; the row is only an index into that log.
    The row that does get written carries how many occurrences it stands for.

    The key must be something the caller cannot widen at will: a closed set, or
    the client address the router appended, which takes a real source per
    value. Anything the caller writes itself turns the throttle into a row per
    attempt.
    """
    now = time.monotonic()
    window = _last_audited.get(key)
    if window is not None and now - window.row_at < window_seconds:
        window.suppressed += 1
        return AuditThrottleDecision(False, 0)

    if window is None:
        if len(_last_audited) >= _MAX_TRACKED:
            cutoff = now - window_seconds
            for stale in [k for k, w in _last_audited.items() if w.row_at < cutoff]:
                del _last_audited[stale]
            if len(_last_audited) >= _MAX_TRACKED:
                # Nothing aged out: more live keys than the bound, so start over.
                _last_audited.clear()
        window = _Window(row_at=now)

    decision = AuditThrottleDecision(audit=True, occurrences=window.suppressed + 1)
    # This row closes the window it reports on; the next one starts empty.
    _last_audited[key] = _Window(row_at=now)
    return decision
