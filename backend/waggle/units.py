"""Byte-size helpers shared by the upload/size-limit error paths."""

# Room for the largest message the schemas accept (200,000 characters), escaped.
DEFAULT_MAX_REQUEST_BYTES = 5 * 1024 * 1024

# On top of a route's file limit: the multipart framing, and enough room that a
# file just over that limit gets the route's own error message instead of the
# framework's generic 413.
REQUEST_OVERHEAD_BYTES = 1024 * 1024


def mb(num_bytes: int) -> int:
    """Whole megabytes in ``num_bytes``, for size-limit error messages."""
    return num_bytes // (1024 * 1024)
