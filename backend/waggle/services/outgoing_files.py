"""Local file storage for outgoing-post attachments.

Files live under ``{data_dir}/outgoing-files/{ref}/{filename}`` from the moment
of upload. The ref-uuid keys both the directory and the entry in
``outgoing_posts.files`` JSON. A ``.meta.json`` sidecar in the same dir
preserves original filename / mime / size / owner so the server stays the source
of truth (clients never re-supply these).

Upload to MM happens at send-time (scheduled_runner) - this avoids MM's
7-day unattached-file expiry biting long-running drafts.

Every ref has an owner, and every read, write and delete has to name that owner.
A ref is a bare uuid: once refs are the only currency attachments travel in, an
unowned one is a capability anybody can spend. A sidecar without a `user_id`
therefore reads as "not found" - fail closed, no grandfathering.

Directory mode is 0700 and files are 0600. Paths never leave the server.

File bytes are Fernet-encrypted at rest (own HKDF domain `waggle-parkedfile-v1`,
see crypto.py), so a volume snapshot or backup does not expose attachment
contents. The sidecar (name/mime/size/owner) stays plaintext - it carries no
file content and the owner field is needed for the ownership check without a key.
"""

from __future__ import annotations

import contextlib
import json
import shutil
import tempfile
import uuid
from dataclasses import dataclass
from pathlib import Path

from ..config import get_settings
from ..crypto import decrypt_parked_file, encrypt_parked_file

OUTGOING_DIR_NAME = "outgoing-files"
UPLOAD_TMP_DIR_NAME = "tmp"
# Fallback only. The real ceiling is the target server's FileSettings.MaxFileSize,
# read from GET /config/client at link time and stored on the account (see
# account.meta['mm_max_file_size']). This value is Mattermost's own default as of
# MM-31277, for when that call failed.
DEFAULT_MAX_FILE_BYTES = 100 * 1024 * 1024
DISK_FREE_MARGIN_BYTES = 100 * 1024 * 1024  # refuse an upload that would leave less
META_FILENAME = ".meta.json"


@dataclass(frozen=True)
class StoredFile:
    ref: str
    name: str
    mime: str
    size: int


class FileTooLargeError(Exception):
    """Bigger than the target Mattermost server accepts."""

    def __init__(self, limit_bytes: int) -> None:
        super().__init__(f"file exceeds {limit_bytes} bytes")
        self.limit_bytes = limit_bytes


class QuotaExceededError(Exception):
    """The user has parked more bytes than they are allowed to."""

    def __init__(self, quota_bytes: int) -> None:
        super().__init__(f"parked-file quota of {quota_bytes} bytes exhausted")
        self.quota_bytes = quota_bytes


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


def configure_upload_tmpdir() -> Path:
    """Move the process temp dir onto the data volume. Call once at startup.

    Starlette spools a multipart body past 1 MB to `tempfile.gettempdir()` while
    parsing, so an upload is fully on disk before any handler runs. Two things
    follow from leaving that on the pod's own filesystem: those bytes count
    against the container's ephemeral-storage limit, where the penalty is
    eviction rather than a failed request, and `disk_free_bytes` below would be
    measuring a different filesystem than the one actually taking the upload.

    tempfile has no per-call hook Starlette exposes, so this is process-global.
    """
    path = Path(get_settings().data_dir) / UPLOAD_TMP_DIR_NAME
    path.mkdir(parents=True, exist_ok=True, mode=0o700)
    tempfile.tempdir = str(path)
    return path


def _read_meta(ref: str) -> dict | None:
    meta_path = _ref_dir(ref) / META_FILENAME
    if not meta_path.is_file():
        return None
    with contextlib.suppress(json.JSONDecodeError, OSError):
        return json.loads(meta_path.read_text(encoding="utf-8"))
    return None


def _parked_secret() -> tuple[str, str | None]:
    s = get_settings()
    legacy = s.secret_key_legacy.get_secret_value() or None
    return s.secret_key.get_secret_value(), legacy


def store_upload(
    *,
    user_id: uuid.UUID,
    filename: str,
    content: bytes,
    mime: str,
    max_file_bytes: int = DEFAULT_MAX_FILE_BYTES,
    quota_bytes: int | None = None,
) -> StoredFile:
    """Persist an uploaded file to local disk; return a fresh ref owned by user_id.

    `user_id` is keyword-only and has no default on purpose: an ownerless ref is a
    capability without a holder, and a default would let one be created by accident.

    Raises FileTooLargeError above the target server's per-file limit,
    QuotaExceededError above the caller's parked-bytes ceiling, and DiskFullError
    when the write would leave the volume near-empty - one user filling the disk
    takes every other user's attachments with them.
    """
    size = len(content)
    if size > max_file_bytes:
        raise FileTooLargeError(max_file_bytes)

    if quota_bytes is not None and total_bytes_for_user(user_id) + size > quota_bytes:
        raise QuotaExceededError(quota_bytes)

    free = disk_free_bytes()
    if free < size + DISK_FREE_MARGIN_BYTES:
        raise DiskFullError(f"insufficient disk space: {free} bytes free")

    ref = uuid.uuid4().hex
    dir_path = _ref_dir(ref)
    dir_path.mkdir(parents=True, exist_ok=False, mode=0o700)
    safe_name = _sanitize_filename(filename)
    file_path = dir_path / safe_name
    secret, secret_legacy = _parked_secret()
    file_path.write_bytes(encrypt_parked_file(content, secret, secret_legacy=secret_legacy))
    file_path.chmod(0o600)

    meta_path = dir_path / META_FILENAME
    meta_path.write_text(
        json.dumps({"name": safe_name, "mime": mime, "size": size, "user_id": str(user_id)}),
        encoding="utf-8",
    )
    meta_path.chmod(0o600)

    return StoredFile(ref=ref, name=safe_name, mime=mime, size=size)


def stat_ref(ref: str, user_id: uuid.UUID) -> StoredFile:
    """Return metadata for a ref the caller owns. Raises FileNotFoundLocalError.

    Somebody else's ref, and a ref with no owner at all, both read as missing: a
    404 tells an attacker nothing a 403 would not.
    """
    meta = _read_meta(ref)
    if meta is None:
        raise FileNotFoundLocalError(ref)
    owner = meta.get("user_id")
    # The sidecar is JSON, so the owner is the id's canonical string form.
    # `owner is None` first so an ownerless capability fails closed.
    if owner is None or owner != str(user_id):
        raise FileNotFoundLocalError(ref)
    return StoredFile(
        ref=ref,
        name=meta["name"],
        mime=meta.get("mime", "application/octet-stream"),
        size=int(meta.get("size", 0)),
    )


def read_file_bytes(ref: str, user_id: uuid.UUID) -> tuple[str, bytes]:
    """Return (filename, decrypted content) for a ref the caller owns."""
    info = stat_ref(ref, user_id)
    file_path = _ref_dir(ref) / info.name
    if not file_path.is_file():
        raise FileNotFoundLocalError(ref)
    secret, secret_legacy = _parked_secret()
    return info.name, decrypt_parked_file(
        file_path.read_bytes(), secret, secret_legacy=secret_legacy
    )


def delete_ref(ref: str, user_id: uuid.UUID) -> None:
    """Remove the directory for a ref the caller owns. No-op if it is not theirs.

    The ownership check is what stops DELETE from being a destructive IDOR once refs
    are the only currency attachments travel in.
    """
    _delete_owned_ref(ref, str(user_id))


def _delete_owned_ref(ref: str, owner_id: str) -> None:
    """delete_ref, keyed on the sidecar's own string form of the owner id, so the
    orphan sweep can pass an owner it read straight back out of a sidecar."""
    meta = _read_meta(ref)
    owner = meta.get("user_id") if meta else None
    if owner is None or owner != owner_id:
        return
    # The meta came out of that directory, so it exists. ignore_errors covers the race
    # where a concurrent delete got there first.
    shutil.rmtree(_ref_dir(ref), ignore_errors=True)


def _iter_ref_dirs() -> list[Path]:
    root = _root()
    if not root.is_dir():
        return []
    return [sub for sub in root.iterdir() if sub.is_dir()]


def _dir_bytes(sub: Path) -> int:
    """Logical (plaintext) bytes in a ref dir, from its sidecar `size`.

    Counts the recorded plaintext size, not the on-disk file size, so at-rest
    encryption overhead never inflates the quota or the usage indicator.
    """
    meta_path = sub / META_FILENAME
    with contextlib.suppress(json.JSONDecodeError, OSError, KeyError, TypeError, ValueError):
        return int(json.loads(meta_path.read_text(encoding="utf-8"))["size"])
    return 0


def total_bytes() -> int:
    """Sum of all stored file sizes - for the Settings disk-usage indicator."""
    return sum(_dir_bytes(sub) for sub in _iter_ref_dirs())


def sweep_orphans(referenced: set[str], max_age_seconds: float, now: float) -> int:
    """Delete parked dirs that no row references and that are older than the cutoff.

    A ref detached in the composer (chip removed, tab closed) is attached to no row, so
    nothing else ever cleans it up. This is that backstop. The age guard keeps it from
    racing a fresh upload that has not been attached to a draft yet - the debounced
    draft-save may not have run.

    Returns the number of dirs removed.
    """
    removed = 0
    for sub in _iter_ref_dirs():
        ref = sub.name
        if ref in referenced:
            continue
        try:
            age = now - sub.stat().st_mtime
        except OSError:
            continue
        if age < max_age_seconds:
            continue
        meta = _read_meta(ref)
        owner = meta.get("user_id") if meta else None
        if owner is None:
            # No owner to attribute it to; remove the dir directly. This only reaches a
            # sidecar-less dir, which no owner-scoped path can read anyway.
            shutil.rmtree(sub, ignore_errors=True)
        else:
            _delete_owned_ref(ref, owner)
        removed += 1
    return removed


def total_bytes_for_user(user_id: uuid.UUID) -> int:
    """Bytes this user has parked on disk.

    Counts what is on disk, not what is attached to a row. A ref only reaches a row
    when the debounced draft-save gets round to it, so a row-based sum would count a
    fresh upload as zero - and the loop that POSTs uploads without ever attaching them
    is exactly the one the quota exists to stop.
    """
    total = 0
    for sub in _iter_ref_dirs():
        meta = _read_meta(sub.name)
        if meta is not None and meta.get("user_id") == str(user_id):
            total += _dir_bytes(sub)
    return total


def _sanitize_filename(name: str) -> str:
    # Strip path separators and any leading dots; cap length. We keep the
    # original name visible to the user but never trust it as a filesystem
    # path component.
    base = Path(name).name or "upload.bin"
    base = base.lstrip(".") or "upload.bin"
    return base[:255]
