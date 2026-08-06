"""Unit tests for waggle.services.outgoing_files.

Cover: ref-dir validation, store_upload (size/quota/disk-full guards), owner
enforcement on stat_ref / read_file_bytes / delete_ref, total_bytes,
total_bytes_for_user, _sanitize_filename.

All tests use a tmp_path-backed data_dir so nothing leaks to /backend/data.
"""

from __future__ import annotations

import json
import shutil
import tempfile
from pathlib import Path

import pytest

from waggle.config import get_settings
from waggle.services import outgoing_files

OWNER = "u-1"
OTHER = "u-2"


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
        user_id=OWNER,
        filename="hello.txt",
        content=b"hello world",
        mime="text/plain",
    )
    assert stored.name == "hello.txt"
    assert stored.size == 11
    assert stored.mime == "text/plain"

    dir_path = isolated_data_dir / outgoing_files.OUTGOING_DIR_NAME / stored.ref
    assert dir_path.is_dir()
    # Encrypted at rest: the raw file is not the plaintext, but decrypts back to it.
    assert (dir_path / "hello.txt").read_bytes() != b"hello world"
    assert outgoing_files.read_file_bytes(stored.ref, OWNER) == ("hello.txt", b"hello world")
    meta = json.loads((dir_path / outgoing_files.META_FILENAME).read_text())
    assert meta == {"name": "hello.txt", "mime": "text/plain", "size": 11, "user_id": OWNER}


def test_store_upload_rejects_oversize() -> None:
    """File larger than the caller's max_file_bytes raises FileTooLargeError."""
    # Small explicit limit so we don't build 100MB in memory.
    with pytest.raises(outgoing_files.FileTooLargeError) as exc:
        outgoing_files.store_upload(
            user_id=OWNER,
            filename="big.bin",
            content=b"x" * 17,
            mime="application/octet-stream",
            max_file_bytes=16,
        )
    assert exc.value.limit_bytes == 16


def test_store_upload_rejects_over_quota(isolated_data_dir) -> None:
    """Parked bytes already on disk count towards the quota."""
    outgoing_files.store_upload(
        user_id=OWNER, filename="a.bin", content=b"x" * 8, mime="application/octet-stream"
    )
    with pytest.raises(outgoing_files.QuotaExceededError) as exc:
        outgoing_files.store_upload(
            user_id=OWNER,
            filename="b.bin",
            content=b"x" * 5,
            mime="application/octet-stream",
            quota_bytes=10,
        )
    assert exc.value.quota_bytes == 10

    # Another user's parked bytes do not eat into this user's quota.
    stored = outgoing_files.store_upload(
        user_id=OTHER,
        filename="b.bin",
        content=b"x" * 5,
        mime="application/octet-stream",
        quota_bytes=10,
    )
    assert stored.size == 5


def test_store_upload_rejects_when_disk_full(monkeypatch) -> None:
    monkeypatch.setattr(outgoing_files, "disk_free_bytes", lambda: 1024)
    with pytest.raises(outgoing_files.DiskFullError, match="insufficient disk space"):
        outgoing_files.store_upload(
            user_id=OWNER, filename="x.bin", content=b"abc", mime="application/octet-stream"
        )


def test_store_upload_sanitizes_filename(isolated_data_dir) -> None:
    stored = outgoing_files.store_upload(
        user_id=OWNER, filename="../../etc/passwd", content=b"contents", mime="text/plain"
    )
    # _sanitize_filename strips path components -> "passwd"
    assert stored.name == "passwd"
    file_path = isolated_data_dir / outgoing_files.OUTGOING_DIR_NAME / stored.ref / "passwd"
    assert file_path.is_file()


# --- stat_ref / read_file_bytes / delete_ref --------------------------------


def test_stat_ref_returns_metadata(isolated_data_dir) -> None:
    stored = outgoing_files.store_upload(
        user_id=OWNER, filename="a.txt", content=b"abc", mime="text/plain"
    )
    info = outgoing_files.stat_ref(stored.ref, OWNER)
    assert info.ref == stored.ref
    assert info.name == "a.txt"
    assert info.mime == "text/plain"
    assert info.size == 3


def test_stat_ref_missing_raises(isolated_data_dir) -> None:
    with pytest.raises(outgoing_files.FileNotFoundLocalError):
        outgoing_files.stat_ref("definitely-missing", OWNER)


def test_stat_ref_other_owner_reads_as_missing(isolated_data_dir) -> None:
    """Someone else's ref is a 404, not a 403 - fail closed, leak nothing."""
    stored = outgoing_files.store_upload(
        user_id=OWNER, filename="a.txt", content=b"abc", mime="text/plain"
    )
    with pytest.raises(outgoing_files.FileNotFoundLocalError):
        outgoing_files.stat_ref(stored.ref, OTHER)


def test_stat_ref_meta_without_user_id_reads_as_missing(isolated_data_dir) -> None:
    """An ownerless sidecar is not grandfathered in."""
    ref = "legacy-ref"
    dir_path = isolated_data_dir / outgoing_files.OUTGOING_DIR_NAME / ref
    dir_path.mkdir(parents=True)
    (dir_path / outgoing_files.META_FILENAME).write_text(json.dumps({"name": "f.txt"}))
    with pytest.raises(outgoing_files.FileNotFoundLocalError):
        outgoing_files.stat_ref(ref, OWNER)


def test_stat_ref_unreadable_meta_reads_as_missing(isolated_data_dir) -> None:
    """A corrupt sidecar names no owner, so the ref is not anybody's."""
    ref = "corrupt-ref"
    dir_path = isolated_data_dir / outgoing_files.OUTGOING_DIR_NAME / ref
    dir_path.mkdir(parents=True)
    (dir_path / outgoing_files.META_FILENAME).write_text("{not json")
    with pytest.raises(outgoing_files.FileNotFoundLocalError):
        outgoing_files.stat_ref(ref, OWNER)


def test_stat_ref_meta_with_defaults(isolated_data_dir) -> None:
    """A meta.json missing 'mime' / 'size' falls back to defaults."""
    ref = "manual-ref"
    dir_path = isolated_data_dir / outgoing_files.OUTGOING_DIR_NAME / ref
    dir_path.mkdir(parents=True)
    (dir_path / outgoing_files.META_FILENAME).write_text(
        json.dumps({"name": "f.txt", "user_id": OWNER})
    )
    info = outgoing_files.stat_ref(ref, OWNER)
    assert info.name == "f.txt"
    assert info.mime == "application/octet-stream"
    assert info.size == 0


def test_read_file_bytes_returns_content(isolated_data_dir) -> None:
    stored = outgoing_files.store_upload(
        user_id=OWNER,
        filename="payload.bin",
        content=b"\x00\x01\x02",
        mime="application/octet-stream",
    )
    name, content = outgoing_files.read_file_bytes(stored.ref, OWNER)
    assert name == "payload.bin"
    assert content == b"\x00\x01\x02"


def test_read_file_bytes_missing_meta_raises(isolated_data_dir) -> None:
    with pytest.raises(outgoing_files.FileNotFoundLocalError):
        outgoing_files.read_file_bytes("not-here", OWNER)


def test_read_file_bytes_other_owner_raises(isolated_data_dir) -> None:
    stored = outgoing_files.store_upload(
        user_id=OWNER, filename="p.bin", content=b"secret", mime="application/octet-stream"
    )
    with pytest.raises(outgoing_files.FileNotFoundLocalError):
        outgoing_files.read_file_bytes(stored.ref, OTHER)


def test_read_file_bytes_meta_present_but_file_missing(isolated_data_dir) -> None:
    """meta.json exists but the named file does not - raises FileNotFoundLocalError."""
    ref = "stale-ref"
    dir_path = isolated_data_dir / outgoing_files.OUTGOING_DIR_NAME / ref
    dir_path.mkdir(parents=True)
    (dir_path / outgoing_files.META_FILENAME).write_text(
        json.dumps(
            {
                "name": "missing.bin",
                "mime": "application/octet-stream",
                "size": 10,
                "user_id": OWNER,
            }
        )
    )
    with pytest.raises(outgoing_files.FileNotFoundLocalError):
        outgoing_files.read_file_bytes(ref, OWNER)


def test_delete_ref_removes_dir(isolated_data_dir) -> None:
    stored = outgoing_files.store_upload(
        user_id=OWNER, filename="x.txt", content=b"x", mime="text/plain"
    )
    dir_path = isolated_data_dir / outgoing_files.OUTGOING_DIR_NAME / stored.ref
    assert dir_path.is_dir()
    outgoing_files.delete_ref(stored.ref, OWNER)
    assert not dir_path.exists()


def test_delete_ref_other_owner_is_noop(isolated_data_dir) -> None:
    """Without the ownership check DELETE would be a destructive IDOR."""
    stored = outgoing_files.store_upload(
        user_id=OWNER, filename="x.txt", content=b"x", mime="text/plain"
    )
    dir_path = isolated_data_dir / outgoing_files.OUTGOING_DIR_NAME / stored.ref
    outgoing_files.delete_ref(stored.ref, OTHER)
    assert dir_path.is_dir()


def test_delete_ref_missing_is_noop(isolated_data_dir) -> None:
    # No exception raised even when the dir doesn't exist.
    outgoing_files.delete_ref("nothing-here", OWNER)


def test_delete_ref_invalid_ref_raises() -> None:
    with pytest.raises(ValueError):
        outgoing_files.delete_ref("../escape", OWNER)


# --- total_bytes ------------------------------------------------------------


def test_total_bytes_returns_zero_when_root_missing(isolated_data_dir) -> None:
    # Root not yet created -> 0
    root = isolated_data_dir / outgoing_files.OUTGOING_DIR_NAME
    assert not root.exists()
    assert outgoing_files.total_bytes() == 0


def test_total_bytes_sums_file_sizes_and_skips_meta(isolated_data_dir) -> None:
    a = outgoing_files.store_upload(
        user_id=OWNER, filename="a.txt", content=b"aaa", mime="text/plain"
    )
    b = outgoing_files.store_upload(
        user_id=OWNER, filename="b.txt", content=b"bbbb", mime="text/plain"
    )
    # 3 + 4 = 7 (meta.json sidecars must not be counted).
    assert outgoing_files.total_bytes() == 7

    # An extra non-dir entry under root must be ignored.
    root = isolated_data_dir / outgoing_files.OUTGOING_DIR_NAME
    (root / "stray.txt").write_text("ignored")
    assert outgoing_files.total_bytes() == 7

    # Confirm both refs accounted for.
    assert outgoing_files.stat_ref(a.ref, OWNER).size == 3
    assert outgoing_files.stat_ref(b.ref, OWNER).size == 4


def test_total_bytes_for_user_counts_only_own_refs(isolated_data_dir) -> None:
    outgoing_files.store_upload(user_id=OWNER, filename="a.txt", content=b"aaa", mime="text/plain")
    outgoing_files.store_upload(user_id=OTHER, filename="b.txt", content=b"bbbb", mime="text/plain")
    # An ownerless dir belongs to nobody's per-user total, but still counts on disk.
    orphan = isolated_data_dir / outgoing_files.OUTGOING_DIR_NAME / "orphan"
    orphan.mkdir(parents=True)
    (orphan / "c.txt").write_bytes(b"ccccc")
    (orphan / outgoing_files.META_FILENAME).write_text(
        json.dumps({"name": "c.txt", "mime": "text/plain", "size": 5})
    )

    assert outgoing_files.total_bytes_for_user(OWNER) == 3
    assert outgoing_files.total_bytes_for_user(OTHER) == 4
    assert outgoing_files.total_bytes_for_user("u-nobody") == 0
    # total_bytes is owner-agnostic: 3 + 4 + 5.
    assert outgoing_files.total_bytes() == 12


def test_total_bytes_ignores_unreadable_sidecar(isolated_data_dir) -> None:
    """A dir whose sidecar is corrupt/missing contributes 0, never raises.

    _dir_bytes reads the recorded plaintext size from the sidecar; a malformed
    sidecar must be swallowed (contextlib.suppress) rather than crash the sum.
    """
    bad = isolated_data_dir / outgoing_files.OUTGOING_DIR_NAME / "bad"
    bad.mkdir(parents=True)
    (bad / "x.bin").write_bytes(b"xx")
    (bad / outgoing_files.META_FILENAME).write_text("{ not valid json")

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


# ---------- ownership + quota ----------------------------------------------


def test_a_ref_belonging_to_someone_else_reads_as_missing(isolated_data_dir):
    """Not a 403: a 404 tells an attacker nothing a 403 would not.

    A ref is a bare uuid. Once refs are the only currency attachments travel in, an
    unowned one is a capability anybody can spend.
    """
    stored = outgoing_files.store_upload(
        user_id="alice", filename="geheim.txt", content=b"x", mime="text/plain"
    )

    with pytest.raises(outgoing_files.FileNotFoundLocalError):
        outgoing_files.stat_ref(stored.ref, "mallory")
    with pytest.raises(outgoing_files.FileNotFoundLocalError):
        outgoing_files.read_file_bytes(stored.ref, "mallory")

    # And the owner still sees it: the check is ownership, not paranoia.
    assert outgoing_files.stat_ref(stored.ref, "alice").name == "geheim.txt"


def test_deleting_someone_elses_ref_is_a_no_op(isolated_data_dir):
    """Without this, DELETE /api/outgoing-files/{ref} is a destructive IDOR."""
    stored = outgoing_files.store_upload(
        user_id="alice", filename="a.txt", content=b"x", mime="text/plain"
    )

    outgoing_files.delete_ref(stored.ref, "mallory")

    assert outgoing_files.stat_ref(stored.ref, "alice").ref == stored.ref


def test_a_ref_without_an_owner_reads_as_missing(isolated_data_dir, tmp_path):
    """Fail closed. A branch that grants access without an owner never closes again."""
    stored = outgoing_files.store_upload(
        user_id="alice", filename="a.txt", content=b"x", mime="text/plain"
    )
    meta_path = tmp_path / "outgoing-files" / stored.ref / outgoing_files.META_FILENAME
    meta = json.loads(meta_path.read_text())
    del meta["user_id"]
    meta_path.write_text(json.dumps(meta))

    with pytest.raises(outgoing_files.FileNotFoundLocalError):
        outgoing_files.stat_ref(stored.ref, "alice")
    # Nobody can delete it either; the TTL sweep is what reaps it.
    outgoing_files.delete_ref(stored.ref, "alice")
    assert meta_path.exists()


def test_quota_counts_only_the_callers_own_bytes(isolated_data_dir):
    outgoing_files.store_upload(
        user_id="alice", filename="a.bin", content=b"x" * 100, mime="application/octet-stream"
    )
    outgoing_files.store_upload(
        user_id="bob", filename="b.bin", content=b"x" * 900, mime="application/octet-stream"
    )

    assert outgoing_files.total_bytes_for_user("alice") == 100
    assert outgoing_files.total_bytes_for_user("bob") == 900
    assert outgoing_files.total_bytes() == 1000


def test_upload_above_the_quota_is_refused(isolated_data_dir):
    """Counts bytes on DISK, not bytes attached to a row.

    A ref only reaches a row when the debounced draft-save gets round to it, so a
    row-based sum would count a fresh upload as zero - and a loop that POSTs uploads
    without ever attaching them is exactly what the quota exists to stop.
    """
    outgoing_files.store_upload(
        user_id="alice",
        filename="a.bin",
        content=b"x" * 800,
        mime="application/octet-stream",
        quota_bytes=1000,
    )

    with pytest.raises(outgoing_files.QuotaExceededError) as exc:
        outgoing_files.store_upload(
            user_id="alice",
            filename="b.bin",
            content=b"x" * 300,
            mime="application/octet-stream",
            quota_bytes=1000,
        )
    assert exc.value.quota_bytes == 1000

    # Another user's quota is their own.
    outgoing_files.store_upload(
        user_id="bob",
        filename="c.bin",
        content=b"x" * 900,
        mime="application/octet-stream",
        quota_bytes=1000,
    )


def test_the_per_file_limit_comes_from_the_caller(isolated_data_dir):
    """The ceiling is the target server's, not a constant of ours."""
    with pytest.raises(outgoing_files.FileTooLargeError) as exc:
        outgoing_files.store_upload(
            user_id="alice",
            filename="big.bin",
            content=b"x" * 101,
            mime="application/octet-stream",
            max_file_bytes=100,
        )
    assert exc.value.limit_bytes == 100


# --- upload spool location --------------------------------------------------


def test_in_flight_uploads_spool_onto_the_data_volume(isolated_data_dir):
    """The filesystem taking the spooled body is the one disk_free_bytes measures.

    Asserted through tempfile itself rather than the returned path: what matters is
    where a temp file actually lands, not that we computed a directory name.
    """
    path = outgoing_files.configure_upload_tmpdir()

    assert path == isolated_data_dir / outgoing_files.UPLOAD_TMP_DIR_NAME
    with tempfile.NamedTemporaryFile() as fh:
        assert Path(fh.name).parent == path
    assert shutil.disk_usage(path).free == outgoing_files.disk_free_bytes()


def test_the_spool_dir_is_private_and_survives_a_second_start(isolated_data_dir):
    """0700, and calling it again on an existing dir is not an error."""
    first = outgoing_files.configure_upload_tmpdir()
    again = outgoing_files.configure_upload_tmpdir()

    assert first == again
    assert first.stat().st_mode & 0o777 == 0o700
