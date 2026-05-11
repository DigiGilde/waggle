"""Unit tests for waggle.services.outgoing_files.

Cover: ref-dir validation, store_upload (size/disk-full guards), stat_ref,
read_file_bytes, delete_ref, total_bytes, _sanitize_filename.

All tests use a tmp_path-backed data_dir so nothing leaks to /backend/data.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from waggle.config import get_settings
from waggle.services import outgoing_files


@pytest.fixture(autouse=True)
def isolated_data_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("WAGGLE_DATA_DIR", str(tmp_path))
    get_settings.cache_clear()
    return tmp_path


# --- ref-dir validation -----------------------------------------------------


@pytest.mark.parametrize(
    "bad_ref",
    [
        "../etc",
        "..",
        "a/b",
        "a\\b",
        "..\\windows",
    ],
)
def test_ref_dir_rejects_traversal(bad_ref) -> None:
    with pytest.raises(ValueError, match="invalid ref"):
        outgoing_files._ref_dir(bad_ref)


def test_ref_dir_returns_path_for_valid_ref(isolated_data_dir) -> None:
    p = outgoing_files._ref_dir("abc123")
    assert p == isolated_data_dir / outgoing_files.OUTGOING_DIR_NAME / "abc123"


# --- store_upload -----------------------------------------------------------


def test_store_upload_writes_file_and_meta(isolated_data_dir) -> None:
    stored = outgoing_files.store_upload(
        filename="hello.txt",
        content=b"hello world",
        mime="text/plain",
    )
    assert stored.name == "hello.txt"
    assert stored.size == 11
    assert stored.mime == "text/plain"

    dir_path = isolated_data_dir / outgoing_files.OUTGOING_DIR_NAME / stored.ref
    assert dir_path.is_dir()
    assert (dir_path / "hello.txt").read_bytes() == b"hello world"
    meta = json.loads((dir_path / outgoing_files.META_FILENAME).read_text())
    assert meta == {"name": "hello.txt", "mime": "text/plain", "size": 11}


def test_store_upload_rejects_oversize(monkeypatch) -> None:
    """File larger than PER_FILE_BYTES_LIMIT raises FileTooLargeError."""
    # Patch the constant to a tiny value to avoid building 100MB in memory.
    monkeypatch.setattr(outgoing_files, "PER_FILE_BYTES_LIMIT", 16)
    with pytest.raises(outgoing_files.FileTooLargeError):
        outgoing_files.store_upload(
            filename="big.bin", content=b"x" * 17, mime="application/octet-stream"
        )


def test_store_upload_rejects_when_disk_full(monkeypatch) -> None:
    monkeypatch.setattr(outgoing_files, "disk_free_bytes", lambda: 1024)
    with pytest.raises(outgoing_files.DiskFullError, match="insufficient disk space"):
        outgoing_files.store_upload(
            filename="x.bin", content=b"abc", mime="application/octet-stream"
        )


def test_store_upload_sanitizes_filename(isolated_data_dir) -> None:
    stored = outgoing_files.store_upload(
        filename="../../etc/passwd", content=b"contents", mime="text/plain"
    )
    # _sanitize_filename strips path components -> "passwd"
    assert stored.name == "passwd"
    file_path = isolated_data_dir / outgoing_files.OUTGOING_DIR_NAME / stored.ref / "passwd"
    assert file_path.is_file()


# --- stat_ref / read_file_bytes / delete_ref --------------------------------


def test_stat_ref_returns_metadata(isolated_data_dir) -> None:
    stored = outgoing_files.store_upload(filename="a.txt", content=b"abc", mime="text/plain")
    info = outgoing_files.stat_ref(stored.ref)
    assert info.ref == stored.ref
    assert info.name == "a.txt"
    assert info.mime == "text/plain"
    assert info.size == 3


def test_stat_ref_missing_raises(isolated_data_dir) -> None:
    with pytest.raises(outgoing_files.FileNotFoundLocalError):
        outgoing_files.stat_ref("definitely-missing")


def test_stat_ref_meta_with_defaults(isolated_data_dir) -> None:
    """A meta.json missing 'mime' / 'size' falls back to defaults."""
    ref = "manual-ref"
    dir_path = isolated_data_dir / outgoing_files.OUTGOING_DIR_NAME / ref
    dir_path.mkdir(parents=True)
    (dir_path / outgoing_files.META_FILENAME).write_text(json.dumps({"name": "f.txt"}))
    info = outgoing_files.stat_ref(ref)
    assert info.name == "f.txt"
    assert info.mime == "application/octet-stream"
    assert info.size == 0


def test_read_file_bytes_returns_content(isolated_data_dir) -> None:
    stored = outgoing_files.store_upload(
        filename="payload.bin", content=b"\x00\x01\x02", mime="application/octet-stream"
    )
    name, content = outgoing_files.read_file_bytes(stored.ref)
    assert name == "payload.bin"
    assert content == b"\x00\x01\x02"


def test_read_file_bytes_missing_meta_raises(isolated_data_dir) -> None:
    with pytest.raises(outgoing_files.FileNotFoundLocalError):
        outgoing_files.read_file_bytes("not-here")


def test_read_file_bytes_meta_present_but_file_missing(isolated_data_dir) -> None:
    """meta.json exists but the named file does not - raises FileNotFoundLocalError."""
    ref = "stale-ref"
    dir_path = isolated_data_dir / outgoing_files.OUTGOING_DIR_NAME / ref
    dir_path.mkdir(parents=True)
    (dir_path / outgoing_files.META_FILENAME).write_text(
        json.dumps({"name": "missing.bin", "mime": "application/octet-stream", "size": 10})
    )
    with pytest.raises(outgoing_files.FileNotFoundLocalError):
        outgoing_files.read_file_bytes(ref)


def test_delete_ref_removes_dir(isolated_data_dir) -> None:
    stored = outgoing_files.store_upload(filename="x.txt", content=b"x", mime="text/plain")
    dir_path = isolated_data_dir / outgoing_files.OUTGOING_DIR_NAME / stored.ref
    assert dir_path.is_dir()
    outgoing_files.delete_ref(stored.ref)
    assert not dir_path.exists()


def test_delete_ref_missing_is_noop(isolated_data_dir) -> None:
    # No exception raised even when the dir doesn't exist.
    outgoing_files.delete_ref("nothing-here")


def test_delete_ref_invalid_ref_raises() -> None:
    with pytest.raises(ValueError):
        outgoing_files.delete_ref("../escape")


# --- total_bytes ------------------------------------------------------------


def test_total_bytes_returns_zero_when_root_missing(isolated_data_dir) -> None:
    # Root not yet created -> 0
    root = isolated_data_dir / outgoing_files.OUTGOING_DIR_NAME
    assert not root.exists()
    assert outgoing_files.total_bytes() == 0


def test_total_bytes_sums_file_sizes_and_skips_meta(isolated_data_dir) -> None:
    a = outgoing_files.store_upload(filename="a.txt", content=b"aaa", mime="text/plain")
    b = outgoing_files.store_upload(filename="b.txt", content=b"bbbb", mime="text/plain")
    # 3 + 4 = 7 (meta.json sidecars must not be counted).
    assert outgoing_files.total_bytes() == 7

    # An extra non-dir entry under root must be ignored.
    root = isolated_data_dir / outgoing_files.OUTGOING_DIR_NAME
    (root / "stray.txt").write_text("ignored")
    assert outgoing_files.total_bytes() == 7

    # Confirm both refs accounted for.
    assert outgoing_files.stat_ref(a.ref).size == 3
    assert outgoing_files.stat_ref(b.ref).size == 4


def test_total_bytes_swallows_oserror(isolated_data_dir, monkeypatch) -> None:
    """stat() raising OSError must be silently skipped (contextlib.suppress).

    The suppress block wraps `total += f.stat().st_size` - we patch stat()
    only on the data file itself (after `is_file()` already returned True)
    by triggering the failure when `.st_size` is read off the result.
    """
    outgoing_files.store_upload(filename="a.txt", content=b"aa", mime="text/plain")

    real_stat = Path.stat

    import stat as stat_module

    class _BadStat:
        # Regular-file mode so is_file() returns True.
        st_mode = stat_module.S_IFREG | 0o600

        @property
        def st_size(self):
            raise OSError("transient stat")

    def boom_stat(self, *args, **kwargs):
        if self.name == "a.txt":
            return _BadStat()
        return real_stat(self, *args, **kwargs)

    monkeypatch.setattr(Path, "stat", boom_stat)
    # Must not raise; the bad-stat file contributes 0 bytes.
    assert outgoing_files.total_bytes() == 0


# --- disk_free_bytes --------------------------------------------------------


def test_disk_free_bytes_creates_root_if_missing(isolated_data_dir) -> None:
    root = isolated_data_dir / outgoing_files.OUTGOING_DIR_NAME
    assert not root.exists()
    free = outgoing_files.disk_free_bytes()
    assert isinstance(free, int)
    assert free >= 0
    assert root.is_dir()


# --- _sanitize_filename -----------------------------------------------------


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("hello.txt", "hello.txt"),
        ("../../passwd", "passwd"),
        ("dir/sub/file.bin", "file.bin"),
        ("", "upload.bin"),
        (".hidden", "hidden"),
        ("..", "upload.bin"),
        (".", "upload.bin"),
    ],
)
def test_sanitize_filename(raw, expected) -> None:
    assert outgoing_files._sanitize_filename(raw) == expected


def test_sanitize_filename_caps_length() -> None:
    long_name = "a" * 300 + ".bin"
    out = outgoing_files._sanitize_filename(long_name)
    assert len(out) == 255
