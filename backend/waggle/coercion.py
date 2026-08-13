"""Coercions from unvalidated upstream JSON to the values our models accept.

An upstream payload (a Mattermost post, an imported bundle) is JSON: any field
can arrive as the wrong type, or not at all. These helpers turn such a value
into something a response model can hold, without raising. A helper belongs
here only if it makes an untrusted value safe; deriving a value from an
already-safe one is not that, and belongs with whatever knows the domain.
Living at the root is what lets `api/`, `services/`, `integrations/` and
`schemas/` all import it.
"""

from __future__ import annotations

from typing import Any


def as_str(value: Any) -> str:
    """Coerce a string field the same way the numeric ones are guarded."""
    return value if isinstance(value, str) else ""


def as_int(value: Any) -> int:
    """Coerce a numeric field; anything else becomes 0.

    A bool is excluded on purpose: it is an int in Python, and a count is not
    a flag. NaN and infinity are floats that `int()` refuses, so they are
    caught rather than raised through a response model.
    """
    if isinstance(value, bool) or not isinstance(value, int | float):
        return 0
    try:
        return int(value)
    except (ValueError, OverflowError):
        return 0
