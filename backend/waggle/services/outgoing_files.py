"""Local file storage for outgoing-post attachments.

Files live under ``{data_dir}/outgoing-files/{ref}/{filename}`` from the moment
of upload. The ref-uuid keys both the directory and the entry in
``outgoing_posts.files`` JSON. A ``meta.json`` sidecar in the same dir
preserves original filename / mime / size so the server stays the source of
truth (clients never re-supply these).

Upload to MM happens at send-time (scheduled_runner) - this avoids MM's
7-day unattached-file expiry biting long-running drafts.

Directory mode is 0700 and files are 0600. Paths never leave the server.
"""

from __future__ import annotations

import contextlib
import json
import shutil
import uuid
from dataclasses import dataclass
from pathlib import Path

from ..config import get_settings

OUTGOING_DIR_NAME = "outgoing-files"
PER_FILE_BYTES_LIMIT = 100 * 1024 * 1024  # MM default cap
DISK_FREE_WARN_BYTES = 500 * 1024 * 1024  # 500 MB free -> warn in UI
META_FILENAME = ".meta.json"


@dataclass(frozen=True)
class StoredFile:
    ref: str
    name: str
    mime: str
    size: int


class FileTooLargeError(Exception):
    pass


class FileNotFoundLocalError(Exception):
    pass


class DiskFullError(Exception):
    pass


def _root() -> Path:
    return Path(get_settings().data_dir) / OUTGOING_DIR_NAME


def _ref_dir(ref: str) -> Path:
    # Reject any ref containing path separators or '..' to make traversal
    # impossible even if a buggy caller forwards untrusted input.
    if "/" in ref or "\\" in ref or ".." in ref:
        raise ValueError(f"invalid ref: {ref!r}")
    return _root() / ref


def disk_free_bytes() -> int:
    root = _root()
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    return shutil.disk_usage(root).free


def store_upload(filename: str, content: bytes, mime: str) -> StoredFile:
    """Persist an uploaded file to local disk; return a fresh ref.

    Raises FileTooLargeError when content exceeds PER_FILE_BYTES_LIMIT.
    Raises DiskFullError when free space is below the file size + 100 MB
    margin (we'd rather refuse the upload than let the disk fill up
    mid-write).
    """
    size = len(content)
    if size > PER_FILE_BYTES_LIMIT:
        raise FileTooLargeError(f"file exceeds {PER_FILE_BYTES_LIMIT} bytes")

    free = disk_free_bytes()
    if free < size + 100 * 1024 * 1024:
        raise DiskFullError(f"insufficient disk space: {free} bytes free")

    ref = uuid.uuid4().hex
    dir_path = _ref_dir(ref)
    dir_path.mkdir(parents=True, exist_ok=False, mode=0o700)
    safe_name = _sanitize_filename(filename)
    file_path = dir_path / safe_name
    file_path.write_bytes(content)
    file_path.chmod(0o600)

    meta_path = dir_path / META_FILENAME
    meta_path.write_text(
        json.dumps({"name": safe_name, "mime": mime, "size": size}),
        encoding="utf-8",
    )
    meta_path.chmod(0o600)

    return StoredFile(ref=ref, name=safe_name, mime=mime, size=size)


def stat_ref(ref: str) -> StoredFile:
    """Return metadata for a stored ref. Raises FileNotFoundLocalError."""
    dir_path = _ref_dir(ref)
    meta_path = dir_path / META_FILENAME
    if not meta_path.is_file():
        raise FileNotFoundLocalError(ref)
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    return StoredFile(
        ref=ref,
        name=meta["name"],
        mime=meta.get("mime", "application/octet-stream"),
        size=int(meta.get("size", 0)),
    )


def read_file_bytes(ref: str) -> tuple[str, bytes]:
    """Return (filename, content) for a stored ref. Raises FileNotFoundLocalError."""
    info = stat_ref(ref)
    file_path = _ref_dir(ref) / info.name
    if not file_path.is_file():
        raise FileNotFoundLocalError(ref)
    return info.name, file_path.read_bytes()


def delete_ref(ref: str) -> None:
    """Remove the directory for a ref. No-op if it doesn't exist."""
    dir_path = _ref_dir(ref)
    if dir_path.is_dir():
        shutil.rmtree(dir_path, ignore_errors=True)


def total_bytes() -> int:
    """Sum of all stored file sizes - for the Settings disk-usage indicator."""
    root = _root()
    if not root.is_dir():
        return 0
    total = 0
    for sub in root.iterdir():
        if sub.is_dir():
            for f in sub.iterdir():
                if f.is_file() and f.name != META_FILENAME:
                    with contextlib.suppress(OSError):
                        total += f.stat().st_size
    return total


def _sanitize_filename(name: str) -> str:
    # Strip path separators and any leading dots; cap length. We keep the
    # original name visible to the user but never trust it as a filesystem
    # path component.
    base = Path(name).name or "upload.bin"
    base = base.lstrip(".") or "upload.bin"
    return base[:255]
