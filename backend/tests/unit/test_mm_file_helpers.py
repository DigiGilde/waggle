"""Unit tests for mm_file/mm_avatar helper functions."""

import pytest

from waggle.api.mm_avatar import (
    _content_disposition,
    _extract_upstream_filename,
    _sanitize_filename,
)


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("normal.docx", "normal.docx"),
        ("../../etc/passwd", ".._.._etc_passwd"),
        ("dir/sub\\name.txt", "dir_sub_name.txt"),
        ("with\x00null.bin", "withnull.bin"),
        ("ctrl\x07char.txt", "ctrlchar.txt"),
        ("", "download"),
        (None, "download"),
        ("..", "download"),
        (".", "download"),
        ("   ", "download"),
    ],
)
def test_sanitize_filename(raw, expected) -> None:
    assert _sanitize_filename(raw) == expected


def test_sanitize_filename_truncates_long_names() -> None:
    long_name = "a" * 300 + ".txt"
    out = _sanitize_filename(long_name)
    assert len(out) == 255


def test_sanitize_filename_keeps_unicode() -> None:
    assert _sanitize_filename("rapport-€-2026.pdf") == "rapport-€-2026.pdf"


def test_content_disposition_inline_for_png() -> None:
    out = _content_disposition("image/png", "x.png")
    assert out.startswith("inline;")
    assert "x.png" in out


def test_content_disposition_inline_without_filename() -> None:
    assert _content_disposition("image/png", None) == "inline"


def test_content_disposition_inline_for_pdf() -> None:
    out = _content_disposition("application/pdf", "doc.pdf")
    assert out.startswith("inline;")
    assert "doc.pdf" in out


def test_content_disposition_attachment_for_docx() -> None:
    out = _content_disposition(
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "report.docx",
    )
    assert out.startswith("attachment;")
    assert 'filename="report.docx"' in out
    assert "filename*=UTF-8''report.docx" in out


def test_content_disposition_attachment_for_svg() -> None:
    out = _content_disposition("image/svg+xml", "logo.svg")
    assert out.startswith("attachment;")


def test_content_disposition_unicode_filename_encoded() -> None:
    out = _content_disposition("application/zip", "rapport-€.zip")
    assert "filename*=UTF-8''rapport-%E2%82%AC.zip" in out
    # ASCII fallback present and safe
    assert 'filename="rapport-_.zip"' in out


def test_content_disposition_traversal_filename_sanitized() -> None:
    out = _content_disposition("application/octet-stream", "../../etc/passwd")
    assert "filename=" in out
    assert "../" not in out
    assert "filename*=UTF-8''.._.._etc_passwd" in out


def test_extract_upstream_filename_from_quoted() -> None:
    headers = {"content-disposition": 'attachment; filename="report.docx"'}
    assert _extract_upstream_filename(headers) == "report.docx"


def test_extract_upstream_filename_from_unquoted() -> None:
    headers = {"content-disposition": "attachment; filename=plain.txt"}
    assert _extract_upstream_filename(headers) == "plain.txt"


def test_extract_upstream_filename_prefers_rfc5987() -> None:
    headers = {
        "content-disposition": (
            "attachment; filename=fallback.txt; filename*=UTF-8''rapport-%E2%82%AC.pdf"
        )
    }
    assert _extract_upstream_filename(headers) == "rapport-€.pdf"


def test_extract_upstream_filename_missing_returns_none() -> None:
    assert _extract_upstream_filename({}) is None
