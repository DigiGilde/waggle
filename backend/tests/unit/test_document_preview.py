from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable

import httpx
import pytest
from pydantic import SecretStr

from tests.office_files import ODF, cfb, multipart_fields, odf, root_entries
from waggle.config import get_settings
from waggle.services import document_preview
from waggle.services.document_preview import (
    PreviewError,
    convert_to_pdf,
    convertible_extension,
    error_page,
    office_extension,
    pdf_filename,
    preview_enabled,
    upload_extension,
)


def _settings(**update):
    defaults = {"document_converter_url": "http://converter:3000"}
    return get_settings().model_copy(update=defaults | update)


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        ("rapport.docx", "docx"),
        ("OUD.DOC", "doc"),
        ("dia's.pptx", "pptx"),
        ("notitie.rtf", "rtf"),
        ("brief.odt", "odt"),
        ("presentatie.odp", "odp"),
        ("oud.ppt", "ppt"),
        ("begroting.v2.ods", None),
        ("begroting.xlsx", None),
        ("oud.xls", None),
        ("foto.png", None),
        ("rapport.pdf", None),
        ("zonder-extensie", None),
        ("", None),
        (None, None),
    ],
)
def test_convertible_extension(name, expected) -> None:
    assert convertible_extension(name) == expected


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        ("begroting.XLSX", "xlsx"),
        ("oud.xls", "xls"),
        ("begroting.ods", "ods"),
        ("rapport.docx", "docx"),
        ("foto.png", None),
        (None, None),
    ],
)
def test_office_extension_counts_spreadsheets_too(name, expected) -> None:
    assert office_extension(name) == expected


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        ("rapport.docx", "rapport.pdf"),
        ("dia's.v2.pptx", "dia's.v2.pdf"),
        (".docx", "document.pdf"),
        ("zonder", "zonder.pdf"),
    ],
)
def test_pdf_filename(name, expected) -> None:
    assert pdf_filename(name) == expected


@pytest.fixture
def fresh_error_log(monkeypatch):
    monkeypatch.setattr(document_preview, "_production_without_credentials_logged", False)


def test_without_a_url_the_preview_is_off() -> None:
    assert preview_enabled(_settings(document_converter_url="")) is False


def test_a_url_turns_it_on_outside_production() -> None:
    assert preview_enabled(_settings(environment="development")) is True


def test_production_with_both_credentials_is_on() -> None:
    settings = _settings(
        environment="production",
        document_converter_username="waggle",
        document_converter_password=SecretStr("s3cret"),
    )
    assert preview_enabled(settings) is True


@pytest.mark.parametrize(
    ("username", "password"),
    [("", ""), ("waggle", ""), ("", "s3cret")],
)
def test_production_without_both_credentials_is_off_and_says_so_once(
    username, password, caplog, fresh_error_log
) -> None:
    settings = _settings(
        environment="production",
        document_converter_username=username,
        document_converter_password=SecretStr(password),
    )
    with caplog.at_level(logging.ERROR, logger=document_preview.__name__):
        assert preview_enabled(settings) is False
        assert preview_enabled(settings) is False
    errors = [r for r in caplog.records if r.name == document_preview.__name__]
    assert len(errors) == 1
    assert errors[0].levelno == logging.ERROR
    assert "s3cret" not in errors[0].getMessage()


@pytest.mark.parametrize(
    ("code", "status"),
    [
        ("not-available", 404),
        ("too-large", 413),
        ("not-supported", 415),
        ("not-a-document", 422),
        ("password-protected", 422),
        ("cannot-convert", 422),
        ("rate-limited", 429),
        ("busy", 503),
        ("unavailable", 503),
        ("timeout", 504),
        ("converter-error", 502),
    ],
)
def test_every_code_has_its_status_and_a_dutch_message(code, status) -> None:
    exc = PreviewError(code)
    assert exc.status_code == status
    assert exc.message.endswith(".")
    assert not {chr(0x2013), chr(0x2014)} & set(exc.message)


def test_codes_without_their_own_words_get_the_generic_message() -> None:
    assert PreviewError("converter-error").message == document_preview.GENERIC_MESSAGE
    assert PreviewError("not-available").message == document_preview.GENERIC_MESSAGE


def test_every_code_has_dutch_copy() -> None:
    assert set(document_preview.MESSAGES) == set(document_preview._STATUS)


def test_the_error_page_is_dutch_static_and_escaped() -> None:
    page = error_page('Fout <b>"x"</b> & meer', '/api/mm/file/a/<x>"y".docx?a=1&b=2')
    assert page.startswith("<!DOCTYPE html>")
    assert '<html lang="nl">' in page
    assert '<meta name="viewport" content="width=device-width, initial-scale=1">' in page
    assert "<title>Geen voorbeeld</title>" in page
    assert "<h1>Geen voorbeeld</h1>" in page
    assert "Fout &lt;b&gt;&quot;x&quot;&lt;/b&gt; &amp; meer" in page
    assert 'href="/api/mm/file/a/&lt;x&gt;&quot;y&quot;.docx?a=1&amp;b=2"' in page
    assert "<script" not in page
    assert "<style" not in page
    assert "style=" not in page


def test_the_error_page_without_a_download_has_no_link() -> None:
    assert "<a " not in error_page("Weg.", None)


def test_upload_extension_passes_the_detected_extension() -> None:
    assert upload_extension("doc", b"{\\rtf1 Hallo}") == "rtf"


@pytest.mark.parametrize(
    ("data", "code"),
    [
        (b"<html></html>", "not-a-document"),
        (cfb(root_entries("EncryptionInfo", "EncryptedPackage")), "password-protected"),
        (odf(f"{ODF}.text", manifest="<m><encryption-data/></m>"), "password-protected"),
    ],
)
def test_upload_extension_rejections_become_preview_errors(data, code) -> None:
    with pytest.raises(PreviewError) as exc:
        upload_extension("docx", data)
    assert exc.value.code == code


def _patch_converter(monkeypatch, handler: Callable[[httpx.Request], httpx.Response], seen=None):
    real_factory = document_preview._make_converter_client

    def factory(settings) -> httpx.AsyncClient:
        client = real_factory(settings)
        # Keep the real base_url and auth; swap only the transport.
        client._transport = httpx.MockTransport(
            lambda req: (seen.append(req) if seen is not None else None) or handler(req)
        )
        return client

    monkeypatch.setattr(document_preview, "_make_converter_client", factory)


async def test_the_request_is_exactly_the_contract(monkeypatch) -> None:
    seen: list[httpx.Request] = []
    _patch_converter(monkeypatch, lambda req: httpx.Response(200, content=b"%PDF-1.7 x"), seen)

    pdf = await convert_to_pdf(b"docx-bytes", "docx", _settings())

    assert pdf == b"%PDF-1.7 x"
    (req,) = seen
    assert req.method == "POST"
    assert str(req.url) == "http://converter:3000/forms/libreoffice/convert"
    assert "authorization" not in req.headers
    assert req.headers["accept-encoding"] == "identity"
    assert multipart_fields(req) == {
        "files": ("document.docx", b"docx-bytes"),
        "nativeTaggedPdf": (None, b"true"),
    }


async def test_sends_basic_auth_when_configured(monkeypatch) -> None:
    seen: list[httpx.Request] = []
    _patch_converter(monkeypatch, lambda req: httpx.Response(200, content=b"%PDF-1.7"), seen)
    settings = _settings(
        document_converter_url="http://converter:3000/",
        document_converter_username="waggle",
        document_converter_password=SecretStr("s3cret"),
    )

    await convert_to_pdf(b"x", "odt", settings)

    assert seen[0].headers["authorization"] == httpx.BasicAuth("waggle", "s3cret")._auth_header
    assert str(seen[0].url) == "http://converter:3000/forms/libreoffice/convert"


@pytest.mark.parametrize(
    ("status", "body", "code"),
    [
        (
            400,
            b"LibreOffice failed to process a document: a password may be required",
            "password-protected",
        ),
        (
            400,
            (
                b"The document 'document.docx' is Password-Protected. Provide its password in the"
                b" 'password' form field."
            ),
            "password-protected",
        ),
        (
            400,
            (
                b"The document 'document.docx' is not password-protected. Remove the 'password'"
                b" form field."
            ),
            "cannot-convert",
        ),
        (
            400,
            (
                b"LibreOffice could not read the document 'document.docx'. Ensure the file is not"
                b" corrupted and that its extension matches its actual format."
            ),
            "cannot-convert",
        ),
        (400, b"is password-protected" + b"x" * 5000, "cannot-convert"),
        (429, b"Too Many Requests", "busy"),
        (503, b"Service Unavailable", "timeout"),
        (422, b"LibreOffice ran out of memory converting the document", "too-large"),
        (500, b"Internal Server Error", "converter-error"),
        (401, b"Unauthorized", "converter-error"),
        (404, b"Not Found", "converter-error"),
        (413, b"Request Entity Too Large", "converter-error"),
        (200, b"<html>not a pdf</html>", "converter-error"),
        (200, b"", "converter-error"),
    ],
)
async def test_converter_answers_are_mapped(monkeypatch, status, body, code) -> None:
    _patch_converter(monkeypatch, lambda req: httpx.Response(status, content=body))

    with pytest.raises(PreviewError) as exc:
        await convert_to_pdf(b"x", "docx", _settings())
    assert exc.value.code == code
    assert exc.value.converter_status == status


@pytest.mark.parametrize("status", [200, 400])
@pytest.mark.parametrize("encoding", ["gzip", "GZIP, identity", "br"])
async def test_a_compressed_answer_is_refused_unread(monkeypatch, status, encoding) -> None:
    async def body():
        # Not valid in any encoding: decoding it would raise instead of this refusal.
        yield b"%PDF-1.7"

    answer = httpx.Response(status, content=body(), headers={"content-encoding": encoding})
    _patch_converter(monkeypatch, lambda req: answer)

    with pytest.raises(PreviewError) as exc:
        await convert_to_pdf(b"x", "docx", _settings())
    assert exc.value.code == "converter-error"
    assert exc.value.converter_status == status


async def test_an_identity_encoded_answer_is_read(monkeypatch) -> None:
    answer = httpx.Response(200, content=b"%PDF-1.7", headers={"content-encoding": "identity"})
    _patch_converter(monkeypatch, lambda req: answer)

    assert await convert_to_pdf(b"x", "docx", _settings()) == b"%PDF-1.7"


async def test_a_pdf_past_the_cap_is_refused(monkeypatch) -> None:
    monkeypatch.setattr(document_preview, "_MAX_PDF_BYTES", 16)

    async def body():
        yield b"%PDF-1.7 " + b"x" * 8
        yield b"x" * 8

    _patch_converter(monkeypatch, lambda req: httpx.Response(200, content=body()))

    with pytest.raises(PreviewError) as exc:
        await convert_to_pdf(b"x", "docx", _settings())
    assert exc.value.code == "converter-error"


async def test_a_pdf_in_chunks_up_to_the_cap_is_fine(monkeypatch) -> None:
    monkeypatch.setattr(document_preview, "_MAX_PDF_BYTES", 16)

    async def body():
        yield b"%PDF-1.7"
        yield b"x" * 8

    _patch_converter(monkeypatch, lambda req: httpx.Response(200, content=body()))

    assert await convert_to_pdf(b"x", "docx", _settings()) == b"%PDF-1.7" + b"x" * 8


async def test_a_trickled_answer_runs_into_the_total_deadline(monkeypatch) -> None:
    monkeypatch.setattr(document_preview, "_CONVERT_DEADLINE_SECONDS", 0.1)
    sent: list[int] = []

    async def body():
        yield b"%PDF-1.7"
        # Every read is quick, so only a deadline over the whole answer ends this.
        for _ in range(50):
            await asyncio.sleep(0.02)
            sent.append(1)
            yield b"x"

    _patch_converter(monkeypatch, lambda req: httpx.Response(200, content=body()))

    with pytest.raises(PreviewError) as exc:
        await convert_to_pdf(b"x", "docx", _settings())
    assert exc.value.code == "timeout"
    assert len(sent) < 50


@pytest.mark.parametrize(
    ("error", "code"),
    [
        (httpx.ReadTimeout("slow"), "timeout"),
        (httpx.WriteTimeout("slow"), "timeout"),
        (httpx.ConnectTimeout("no route"), "unavailable"),
        (httpx.PoolTimeout("no slot"), "unavailable"),
        (httpx.ConnectError("refused"), "unavailable"),
        (httpx.RemoteProtocolError("dropped"), "unavailable"),
    ],
)
async def test_transport_failures_are_mapped(monkeypatch, error, code) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise error

    _patch_converter(monkeypatch, handler)

    with pytest.raises(PreviewError) as exc:
        await convert_to_pdf(b"x", "docx", _settings())
    assert exc.value.code == code
    assert exc.value.converter_status is None
