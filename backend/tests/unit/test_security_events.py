"""The split between an audit row and a log line, and the throttle behind it.

The throttle is what keeps a scripted flood from writing a row per attempt, so
its window and its bound are asserted here rather than trusted.
"""

from structlog.testing import CapturingLogger

from waggle import security_events
from waggle.security_events import audit_throttle_allows, log_security_event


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

    assert audit_throttle_allows("login_failed:origin-a") is True
    assert audit_throttle_allows("login_failed:origin-a") is False
    # A different origin has its own budget.
    assert audit_throttle_allows("login_failed:origin-b") is True


def test_an_aged_entry_is_audited_again(monkeypatch) -> None:
    _fresh(monkeypatch)
    assert audit_throttle_allows("k", window_seconds=300) is True

    security_events._last_audited["k"] -= 301

    assert audit_throttle_allows("k", window_seconds=300) is True


def test_aged_entries_are_evicted_before_the_bound_is_hit(monkeypatch) -> None:
    aged = {f"old-{i}": -10_000.0 for i in range(security_events._MAX_TRACKED)}
    monkeypatch.setattr(security_events, "_last_audited", aged)

    assert audit_throttle_allows("new") is True
    assert "old-0" not in security_events._last_audited
    assert "new" in security_events._last_audited


def test_a_table_of_live_entries_is_cleared_rather_than_grown(monkeypatch) -> None:
    """More distinct origins than the bound: start over instead of growing.

    That is the flood case the throttle exists for, so it must not be the
    case where memory use is unbounded.
    """
    import time

    now = time.monotonic()
    live = {f"live-{i}": now for i in range(security_events._MAX_TRACKED)}
    monkeypatch.setattr(security_events, "_last_audited", live)

    assert audit_throttle_allows("new") is True
    assert security_events._last_audited == {"new": security_events._last_audited["new"]}
