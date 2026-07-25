"""Shared MM-error classification: the permanent-status table and its lookup."""

from __future__ import annotations

from waggle.mm_errors import (
    PERMANENT_MM_DETAIL,
    PERMANENT_MM_STATUSES,
    permanent_mm_detail,
)


def test_statuses_and_detail_stay_in_sync() -> None:
    # A status added to one without the other would KeyError in _settle_mm_error;
    # pin the coupling so that drift fails fast here instead.
    assert set(PERMANENT_MM_STATUSES) == set(PERMANENT_MM_DETAIL)


def test_permanent_detail_returns_dutch_reason_for_each_status() -> None:
    for status in PERMANENT_MM_STATUSES:
        detail = permanent_mm_detail(status)
        assert detail == PERMANENT_MM_DETAIL[status]
        assert detail


def test_permanent_detail_is_none_for_transient_or_missing() -> None:
    assert permanent_mm_detail(500) is None
    assert permanent_mm_detail(429) is None
    assert permanent_mm_detail(None) is None
