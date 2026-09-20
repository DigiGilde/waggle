"""The split between an audit row and a log line, and the throttle behind it.

The throttle is what keeps a scripted flood from writing a row per attempt, so
its window and its bound are asserted here rather than trusted.
"""

from structlog.testing import CapturingLogger

from waggle import security_events
from waggle.security_events import audit_throttle, log_security_event


def _capture(monkeypatch) -> CapturingLogger:
    cap = CapturingLogger()
    monkeypatch.setattr(security_events, "log", cap)
    return cap


def _fresh(monkeypatch) -> None:
    monkeypatch.setattr(security_events, "_last_audited", {})


def test_a_security_line_carries_the_fields_bio2_asks_for(monkeypatch) -> None:
    cap = _capture(monkeypatch)

    log_security_event(
        "csrf_blocked", obj="/api/cards", result="refused", reason="origin_not_allowed"
    )

    call = cap.calls[0]
    assert call.method_name == "warning"
    assert call.args == ("csrf_blocked",)
    assert call.kwargs["object"] == "/api/cards"
    assert call.kwargs["result"] == "refused"
    assert call.kwargs["reason"] == "origin_not_allowed"
    assert call.kwargs["actor"] is None


def test_the_first_occurrence_in_a_window_is_audited_and_the_next_is_not(monkeypatch) -> None:
    _fresh(monkeypatch)

    assert audit_throttle("login_failed:reason-a").audit is True
    assert audit_throttle("login_failed:reason-a").audit is False
    # A different reason has its own budget.
    assert audit_throttle("login_failed:reason-b").audit is True


def test_a_single_failure_reads_as_one_occurrence(monkeypatch) -> None:
    _fresh(monkeypatch)

    decision = audit_throttle("k", origin="origin-a")

    assert (decision.occurrences, decision.distinct_origins) == (1, 1)
    assert decision.distinct_origins_capped is False


def test_the_next_row_counts_what_the_window_suppressed(monkeypatch) -> None:
    _fresh(monkeypatch)
    assert audit_throttle("k", origin="origin-a", window_seconds=300).audit is True
    for _ in range(4):
        audit_throttle("k", origin="origin-a", window_seconds=300)

    security_events._last_audited["k"].row_at -= 301
    decision = audit_throttle("k", origin="origin-a", window_seconds=300)

    assert decision.audit is True
    assert decision.occurrences == 5, "the four suppressed plus this one"
    assert decision.distinct_origins == 1


def test_a_rotated_origin_shows_up_as_a_distinct_count(monkeypatch) -> None:
    """The count is the signal; the values themselves are never kept."""
    _fresh(monkeypatch)
    assert audit_throttle("k", origin="origin-0", window_seconds=300).audit is True
    for i in range(1, 10):
        audit_throttle("k", origin=f"origin-{i}", window_seconds=300)

    security_events._last_audited["k"].row_at -= 301
    decision = audit_throttle("k", origin="origin-99", window_seconds=300)

    assert decision.occurrences == 10
    assert decision.distinct_origins == 10, "nine rotated plus the one writing the row"
    assert decision.distinct_origins_capped is False


def test_the_distinct_count_stops_at_the_bound_and_says_so(monkeypatch) -> None:
    _fresh(monkeypatch)
    cap = security_events.MAX_TRACKED_ORIGINS_PER_KEY
    assert audit_throttle("k", origin="origin-0", window_seconds=300).audit is True
    for i in range(1, cap + 50):
        audit_throttle("k", origin=f"origin-{i}", window_seconds=300)

    assert len(security_events._last_audited["k"].origins) == cap
    security_events._last_audited["k"].row_at -= 301
    decision = audit_throttle("k", origin="origin-last", window_seconds=300)

    assert decision.distinct_origins == cap
    assert decision.distinct_origins_capped is True


def test_an_occurrence_without_an_origin_is_still_counted(monkeypatch) -> None:
    _fresh(monkeypatch)
    assert audit_throttle("k", window_seconds=300).audit is True
    audit_throttle("k", window_seconds=300)

    security_events._last_audited["k"].row_at -= 301
    decision = audit_throttle("k", window_seconds=300)

    assert (decision.occurrences, decision.distinct_origins) == (2, 0)


def test_an_aged_entry_is_audited_again(monkeypatch) -> None:
    _fresh(monkeypatch)
    assert audit_throttle("k", window_seconds=300).audit is True

    security_events._last_audited["k"].row_at -= 301

    assert audit_throttle("k", window_seconds=300).audit is True


def test_aged_entries_are_evicted_before_the_bound_is_hit(monkeypatch) -> None:
    aged = {
        f"old-{i}": security_events._Window(row_at=-10_000.0)
        for i in range(security_events._MAX_TRACKED)
    }
    monkeypatch.setattr(security_events, "_last_audited", aged)

    assert audit_throttle("new").audit is True
    assert "old-0" not in security_events._last_audited
    assert "new" in security_events._last_audited


def test_a_table_of_live_entries_is_cleared_rather_than_grown(monkeypatch) -> None:
    """More distinct keys than the bound: start over instead of growing.

    That is the flood case the throttle exists for, so it must not be the
    case where memory use is unbounded.
    """
    import time

    now = time.monotonic()
    live = {
        f"live-{i}": security_events._Window(row_at=now)
        for i in range(security_events._MAX_TRACKED)
    }
    monkeypatch.setattr(security_events, "_last_audited", live)

    assert audit_throttle("new").audit is True
    assert list(security_events._last_audited) == ["new"]
