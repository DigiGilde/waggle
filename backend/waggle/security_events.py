"""Security events: what becomes an audit row, and what stays a log line.

Refusals a caller can produce at will - a rejected Origin, a rate-limit hit, a
stale cookie, an SSRF-blocked URL - are log-only: a row per refusal would buy
a flood the unbounded writes on a tenant table that the rate limiter denies.
A row goes to what is bounded by something other than the caller's patience,
and where even that is thin (a failed login) `audit_throttle_allows` caps it.
"""

import time

import structlog

log = structlog.get_logger("waggle.security")

AUDIT_THROTTLE_WINDOW_SECONDS = 300.0
_MAX_TRACKED = 2048
_last_audited: dict[str, float] = {}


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


def audit_throttle_allows(
    key: str, *, window_seconds: float = AUDIT_THROTTLE_WINDOW_SECONDS
) -> bool:
    """True at most once per key per window (default 5 minutes).

    Every occurrence is still logged; the row is only an index into that log.

    The key must come from a closed set the caller cannot widen. Mixing in
    anything client-controlled (the derived client address above all) turns the
    throttle into a row per attempt.
    """
    now = time.monotonic()
    last = _last_audited.get(key)
    if last is not None and now - last < window_seconds:
        return False
    if len(_last_audited) >= _MAX_TRACKED:
        cutoff = now - window_seconds
        for stale in [k for k, seen in _last_audited.items() if seen < cutoff]:
            del _last_audited[stale]
        if len(_last_audited) >= _MAX_TRACKED:
            # Nothing aged out: more live origins than the bound, so start over.
            _last_audited.clear()
    _last_audited[key] = now
    return True
