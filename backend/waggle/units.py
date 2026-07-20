"""Byte-size helpers shared by the upload/size-limit error paths."""


def mb(num_bytes: int) -> int:
    """Whole megabytes in ``num_bytes``, for size-limit error messages."""
    return num_bytes // (1024 * 1024)
