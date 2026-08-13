"""Unit tests for the upstream-JSON coercions."""

from __future__ import annotations

from waggle.coercion import as_int, as_str


def test_as_str_passes_a_string_and_flattens_everything_else():
    assert as_str("x") == "x"
    assert as_str(None) == ""
    assert as_str(3) == ""


def test_as_int_passes_an_int_and_truncates_a_float():
    assert as_int(3) == 3
    assert as_int(3.9) == 3


def test_as_int_rejects_what_is_not_a_number():
    assert as_int("3") == 0
    assert as_int(None) == 0
    # A bool is an int in Python; a count is not a flag.
    assert as_int(True) == 0


def test_as_int_survives_a_float_it_cannot_truncate():
    assert as_int(float("nan")) == 0
    assert as_int(float("inf")) == 0
