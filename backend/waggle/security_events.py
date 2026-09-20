"""Security events: what becomes an audit row, and what stays a log line.

Refusals a caller can produce at will - a rejected Origin, a rate-limit hit, a
stale cookie, an SSRF-blocked URL - are log-only: a row per refusal would buy
a flood the unbounded writes on a tenant table that the rate limiter denies.
A row goes to what is bounded by something other than the caller's patience,
and where even that is thin (a failed login) `audit_throttle` caps it.
"""

import time
from dataclasses import dataclass, field

import structlog

log = structlog.get_logger("waggle.security")

AUDIT_THROTTLE_WINDOW_SECONDS = 300.0
_MAX_TRACKED = 2048
# Per key, how many distinct origins are tracked before the count stops
# rising. Past it the decision says so, so the row reads "at least this many"
# instead of a number that quietly stopped counting.
MAX_TRACKED_ORIGINS_PER_KEY = 64


@dataclass
class _Window:
    """What happened for one key since the row that opened this window."""

    row_at: float
    suppressed: int = 0
    # Origin *values* are never kept beyond this window and never leave it.
    # They are client-supplied, so a stored or sampled one would let an
    # attacker have us record a third party as the source of their flood; the
    # count carries the signal without the accusation.
    origins: set[str] = field(default_factory=set)
    origins_capped: bool = False


@dataclass(frozen=True, slots=True)
class AuditThrottleDecision:
    """Whether to write a row, and what the suppressed occurrences amount to.

    The counts are per process: a restart or a second replica counts its own.
    They are an order of magnitude, never a total.
    """

    audit: bool
    occurrences: int
    distinct_origins: int
    distinct_origins_capped: bool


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


def _note(window: _Window, origin: str | None) -> None:
    if origin is None:
        return
    if origin in window.origins:
        return
    if len(window.origins) >= MAX_TRACKED_ORIGINS_PER_KEY:
        window.origins_capped = True
        return
    window.origins.add(origin)


def audit_throttle(
    key: str,
    *,
    origin: str | None = None,
    window_seconds: float = AUDIT_THROTTLE_WINDOW_SECONDS,
) -> AuditThrottleDecision:
    """Audit at most once per key per window (default 5 minutes).

    Every occurrence is still logged; the row is only an index into that log.
    The row that does get written carries how many occurrences it stands for
    and how many distinct origins they came from - a high distinct count is
    what header rotation looks like from here.

    The key must come from a closed set the caller cannot widen. Mixing in
    anything client-controlled (the derived client address above all) turns the
    throttle into a row per attempt.
    """
    now = time.monotonic()
    window = _last_audited.get(key)
    if window is not None and now - window.row_at < window_seconds:
        window.suppressed += 1
        _note(window, origin)
        return AuditThrottleDecision(False, 0, 0, False)

    if window is None:
        if len(_last_audited) >= _MAX_TRACKED:
            cutoff = now - window_seconds
            for stale in [k for k, w in _last_audited.items() if w.row_at < cutoff]:
                del _last_audited[stale]
            if len(_last_audited) >= _MAX_TRACKED:
                # Nothing aged out: more live keys than the bound, so start over.
                _last_audited.clear()
        window = _Window(row_at=now)

    _note(window, origin)
    decision = AuditThrottleDecision(
        audit=True,
        occurrences=window.suppressed + 1,
        distinct_origins=len(window.origins),
        distinct_origins_capped=window.origins_capped,
    )
    # This row closes the window it reports on; the next one starts empty.
    _last_audited[key] = _Window(row_at=now)
    return decision
