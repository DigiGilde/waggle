from __future__ import annotations

import asyncio
import uuid
from collections.abc import Callable

import httpx
import pytest
from starlette.requests import Request
from structlog.testing import CapturingLogger

from devtools import fake_files
from tests.office_files import cfb, multipart_fields, root_entries
from waggle.api import mm_avatar
from waggle.config import get_settings
from waggle.services import document_preview

from .test_mm_file import _patch_upstream, _seed_mm_account

DOCX = fake_files.docx_bytes("devdocx1")
PREVIEW_TYPE = "/problems/document-preview/"


@pytest.fixture(autouse=True)
def fresh_slots(monkeypatch):
    # An asyncio primitive binds to the loop of its first contended wait, and
    # every test runs on a loop of its own.
    monkeypatch.setattr(mm_avatar, "_FETCH_SLOTS", asyncio.Semaphore(2))
    monkeypatch.setattr(mm_avatar, "_CONVERT_SLOT", asyncio.Semaphore(1))
    monkeypatch.setattr(mm_avatar, "_PREVIEWS_IN_FLIGHT", set())


@pytest.fixture
def converter_url(monkeypatch):
    monkeypatch.setenv("WAGGLE_DOCUMENT_CONVERTER_URL", "http://converter:3000")
    get_settings.cache_clear()
    yield
    monkeypatch.delenv("WAGGLE_DOCUMENT_CONVERTER_URL")
    get_settings.cache_clear()


@pytest.fixture
def log(monkeypatch) -> CapturingLogger:
    cap = CapturingLogger()
    monkeypatch.setattr(mm_avatar, "log", cap)
    return cap


def _lines(cap: CapturingLogger, event: str) -> list[dict]:
    return [c.kwargs for c in cap.calls if c.args == (event,)]


def _assert_released() -> None:
    assert mm_avatar._FETCH_SLOTS._value == 2
    assert mm_avatar._CONVERT_SLOT.locked() is False
    assert not mm_avatar._PREVIEWS_IN_FLIGHT


def _patch_converter(
    monkeypatch, handler: Callable[[httpx.Request], httpx.Response], seen: list | None = None
) -> None:
    real_factory = document_preview._make_converter_client

    def _factory(settings) -> httpx.AsyncClient:
        client = real_factory(settings)
        client._transport = httpx.MockTransport(
            lambda req: (seen.append(req) if seen is not None else None) or handler(req)
        )
        return client

    monkeypatch.setattr(document_preview, "_make_converter_client", _factory)


def _pdf(req: httpx.Request) -> httpx.Response:
    return httpx.Response(200, content=b"%PDF-1.7 test")


def _upstream_file(name: str, content=DOCX, headers: dict | None = None, seen=None):
    def handler(request: httpx.Request) -> httpx.Response:
        if seen is not None:
            seen.append(request)
        return httpx.Response(
            200,
            content=content,
            headers={
                "content-type": "application/octet-stream",
                "content-disposition": f'attachment; filename="{name}"',
                **(headers or {}),
            },
        )

    return handler


def _assert_problem(r: httpx.Response, status: int, code: str) -> None:
    assert r.status_code == status, r.text
    assert r.headers["content-type"] == "application/problem+json"
    body = r.json()
    assert body["type"] == PREVIEW_TYPE + code
    assert body["status"] == status
    assert body["title"] == "Geen voorbeeld"
    assert body["detail"] == document_preview.PreviewError(code).message


async def _get(client, acct, name: str = "voorbeeld.pdf", file_id: str = "abc123", **headers):
    return await client.get(
        f"/api/mm/file/{file_id}/pdf/{name}?account_id={acct.id}", headers=headers
    )


async def test_converts_a_docx_to_an_inline_uncached_pdf(
    logged_in_client, session, user_id, monkeypatch, converter_url, log
) -> None:
    acct = await _seed_mm_account(session, user_id)
    upstream: list[httpx.Request] = []
    _patch_upstream(monkeypatch, _upstream_file("Notulen overleg.docx", seen=upstream))
    seen: list[httpx.Request] = []
    _patch_converter(monkeypatch, _pdf, seen)

    r = await _get(logged_in_client, acct)

    assert r.status_code == 200, r.text
    assert r.content == b"%PDF-1.7 test"
    assert upstream[0].headers["accept-encoding"] == "identity"
    assert r.headers["content-type"] == "application/pdf"
    assert r.headers["cache-control"] == "no-store"
    assert r.headers["x-content-type-options"] == "nosniff"
    cd = r.headers["content-disposition"]
    assert cd.startswith("inline;")
    assert "Notulen%20overleg.pdf" in cd

    (req,) = seen
    assert str(req.url) == "http://converter:3000/forms/libreoffice/convert"
    assert multipart_fields(req) == {
        "files": ("document.docx", DOCX),
        "nativeTaggedPdf": (None, b"true"),
    }
    _assert_released()

    (line,) = _lines(log, "document_preview")
    assert set(line) == {"outcome", "ext", "size", "queue_ms", "convert_ms", "converter_status"}
    assert line["outcome"] == "ok"
    assert line["converter_status"] == 200
    assert line["ext"] == "docx"
    assert line["size"] == "<100k"
    assert isinstance(line["queue_ms"], int)
    assert isinstance(line["convert_ms"], int)


@pytest.mark.parametrize(
    ("name", "content", "upload"),
    [
        ("memo.doc", fake_files.rtf_bytes("devrtf1"), "document.rtf"),
        ("memo.rtf", fake_files.rtf_bytes("devrtf1"), "document.rtf"),
        ("brief.odt", fake_files.odt_bytes("devodt1"), "document.odt"),
        ("dia's.PPTX", fake_files.pptx_bytes("devpptx1"), "document.pptx"),
        ("overzicht.odp", fake_files.odp_bytes("devodp1"), "document.odp"),
        ("oud.doc", cfb(root_entries("WordDocument")), "document.doc"),
        ("oud.ppt", cfb(root_entries("PowerPoint Document")), "document.ppt"),
    ],
)
async def test_the_converter_gets_what_the_bytes_are(
    logged_in_client, session, user_id, monkeypatch, converter_url, name, content, upload
) -> None:
    acct = await _seed_mm_account(session, user_id)
    _patch_upstream(monkeypatch, _upstream_file(name, content))
    seen: list[httpx.Request] = []
    _patch_converter(monkeypatch, _pdf, seen)

    r = await _get(logged_in_client, acct)

    assert r.status_code == 200, r.text
    assert multipart_fields(seen[0])["files"] == (upload, content)


async def test_exactly_at_the_size_limit_is_converted(
    logged_in_client, session, user_id, monkeypatch, converter_url
) -> None:
    monkeypatch.setattr(document_preview, "MAX_SOURCE_BYTES", len(DOCX))
    acct = await _seed_mm_account(session, user_id)
    _patch_upstream(monkeypatch, _upstream_file("klein.docx"))
    _patch_converter(monkeypatch, _pdf)

    r = await _get(logged_in_client, acct)

    assert r.status_code == 200, r.text


async def test_not_available_without_a_converter(logged_in_client, session, user_id, log) -> None:
    acct = await _seed_mm_account(session, user_id)

    r = await _get(logged_in_client, acct)

    _assert_problem(r, 404, "not-available")
    (line,) = _lines(log, "document_preview")
    assert line["outcome"] == "not-available"
    assert line["ext"] == "-"
    assert line["size"] == "-"
    assert line["converter_status"] is None


async def test_not_available_in_production_without_credentials(
    logged_in_client, session, user_id, monkeypatch, converter_url
) -> None:
    monkeypatch.setattr(document_preview, "_production_without_credentials_logged", False)
    real = document_preview.preview_enabled
    monkeypatch.setattr(
        document_preview,
        "preview_enabled",
        lambda settings: real(settings.model_copy(update={"environment": "production"})),
    )
    acct = await _seed_mm_account(session, user_id)
    upstream: list[httpx.Request] = []
    _patch_upstream(monkeypatch, _upstream_file("a.docx", seen=upstream))

    r = await _get(logged_in_client, acct)

    _assert_problem(r, 404, "not-available")
    assert upstream == []


async def test_400_on_a_malformed_file_id(
    logged_in_client, session, user_id, converter_url, log
) -> None:
    acct = await _seed_mm_account(session, user_id)

    r = await _get(logged_in_client, acct, file_id="abc-123")

    assert r.status_code == 400
    assert _lines(log, "document_preview")[0]["outcome"] == "http-400"


async def test_another_users_account_is_not_found(
    logged_in_client, session, monkeypatch, converter_url
) -> None:
    from waggle.models import User

    other = User(oidc_sub="someone-else", email="other@example.com")
    session.add(other)
    await session.flush()
    acct = await _seed_mm_account(session, other.id)
    _patch_upstream(monkeypatch, _upstream_file("a.docx"))

    r = await _get(logged_in_client, acct)

    assert r.status_code == 404


async def test_busy_when_no_fetch_slot_frees_up(
    logged_in_client, session, user_id, monkeypatch, converter_url, log
) -> None:
    monkeypatch.setattr(mm_avatar, "_SLOT_WAIT_SECONDS", 0.05)
    acct = await _seed_mm_account(session, user_id)
    upstream: list[httpx.Request] = []
    _patch_upstream(monkeypatch, _upstream_file("a.docx", seen=upstream))
    await mm_avatar._FETCH_SLOTS.acquire()
    await mm_avatar._FETCH_SLOTS.acquire()
    try:
        r = await _get(logged_in_client, acct)
    finally:
        mm_avatar._FETCH_SLOTS.release()
        mm_avatar._FETCH_SLOTS.release()

    _assert_problem(r, 503, "busy")
    assert upstream == []
    _assert_released()
    (line,) = _lines(log, "document_preview")
    assert line["outcome"] == "busy"
    assert line["queue_ms"] >= 40


async def test_busy_when_the_converter_slot_does_not_free_up(
    logged_in_client, session, user_id, monkeypatch, converter_url, log
) -> None:
    monkeypatch.setattr(mm_avatar, "_SLOT_WAIT_SECONDS", 0.05)
    acct = await _seed_mm_account(session, user_id)
    upstream: list[httpx.Request] = []
    _patch_upstream(monkeypatch, _upstream_file("a.docx", seen=upstream))
    seen: list[httpx.Request] = []
    _patch_converter(monkeypatch, _pdf, seen)
    await mm_avatar._CONVERT_SLOT.acquire()
    try:
        r = await _get(logged_in_client, acct)
        assert mm_avatar._FETCH_SLOTS._value == 2
    finally:
        mm_avatar._CONVERT_SLOT.release()

    _assert_problem(r, 503, "busy")
    assert len(upstream) == 1
    assert seen == []
    _assert_released()
    assert _lines(log, "document_preview")[0]["outcome"] == "busy"


async def test_one_preview_per_user_at_a_time(
    logged_in_client, session, user_id, monkeypatch, converter_url, log
) -> None:
    acct = await _seed_mm_account(session, user_id)
    upstream: list[httpx.Request] = []
    _patch_upstream(monkeypatch, _upstream_file("a.docx", seen=upstream))
    mm_avatar._PREVIEWS_IN_FLIGHT.add(user_id)

    r = await _get(logged_in_client, acct)

    _assert_problem(r, 503, "busy")
    assert upstream == []
    assert list(mm_avatar._PREVIEWS_IN_FLIGHT) == [user_id]
    assert mm_avatar._FETCH_SLOTS._value == 2
    line = _lines(log, "document_preview")[0]
    assert line["outcome"] == "busy"
    assert line["queue_ms"] == 0


async def test_another_users_slow_fetch_does_not_block_this_one(
    logged_in_client, session, user_id, monkeypatch, converter_url
) -> None:
    acct = await _seed_mm_account(session, user_id)
    _patch_upstream(monkeypatch, _upstream_file("a.docx"))
    _patch_converter(monkeypatch, _pdf)
    mm_avatar._PREVIEWS_IN_FLIGHT.add(uuid.uuid4())
    await mm_avatar._FETCH_SLOTS.acquire()
    try:
        r = await _get(logged_in_client, acct)
    finally:
        mm_avatar._FETCH_SLOTS.release()

    assert r.status_code == 200, r.text
    assert len(mm_avatar._PREVIEWS_IN_FLIGHT) == 1


async def test_the_fetch_slot_is_held_until_the_converter_slot_is_taken(
    logged_in_client, session, user_id, monkeypatch, converter_url
) -> None:
    acct = await _seed_mm_account(session, user_id)
    _patch_upstream(monkeypatch, _upstream_file("a.docx"))
    free_fetch_slots: list[int] = []

    def convert(req: httpx.Request) -> httpx.Response:
        free_fetch_slots.append(mm_avatar._FETCH_SLOTS._value)
        return _pdf(req)

    _patch_converter(monkeypatch, convert)
    waiting = asyncio.Event()
    take_slot = mm_avatar._take_slot

    async def take(slot, trace) -> None:
        if slot is mm_avatar._CONVERT_SLOT:
            waiting.set()
        await take_slot(slot, trace)

    monkeypatch.setattr(mm_avatar, "_take_slot", take)
    await mm_avatar._CONVERT_SLOT.acquire()

    request = asyncio.create_task(_get(logged_in_client, acct))
    await asyncio.wait_for(waiting.wait(), 5)
    await asyncio.sleep(0.02)
    free_fetch_slots.append(mm_avatar._FETCH_SLOTS._value)
    mm_avatar._CONVERT_SLOT.release()
    r = await request

    assert r.status_code == 200, r.text
    assert free_fetch_slots == [1, 2]
    _assert_released()


async def _slow_upstream(started: asyncio.Event):
    started.set()
    for _ in range(500):
        await asyncio.sleep(0.01)
        yield b"x"


async def _slow_pdf(started: asyncio.Event):
    started.set()
    yield b"%PDF-1.7"
    for _ in range(500):
        await asyncio.sleep(0.01)
        yield b"x"


@pytest.mark.parametrize("phase", ["fetch", "convert"])
async def test_a_cancelled_request_releases_everything(
    logged_in_client, session, user_id, monkeypatch, converter_url, phase
) -> None:
    acct = await _seed_mm_account(session, user_id)
    started = asyncio.Event()
    if phase == "fetch":
        _patch_upstream(monkeypatch, _upstream_file("a.docx", content=_slow_upstream(started)))
    else:
        _patch_upstream(monkeypatch, _upstream_file("a.docx"))
        _patch_converter(monkeypatch, lambda req: httpx.Response(200, content=_slow_pdf(started)))

    request = asyncio.create_task(_get(logged_in_client, acct))
    await asyncio.wait_for(started.wait(), 5)
    await asyncio.sleep(0.02)
    held = mm_avatar._FETCH_SLOTS._value, mm_avatar._CONVERT_SLOT.locked()
    request.cancel()
    with pytest.raises(asyncio.CancelledError):
        await request

    assert held == ((1, False) if phase == "fetch" else (2, True))
    _assert_released()


async def test_waits_for_the_slots_within_the_budget(
    logged_in_client, session, user_id, monkeypatch, converter_url
) -> None:
    acct = await _seed_mm_account(session, user_id)
    _patch_upstream(monkeypatch, _upstream_file("a.docx"))
    _patch_converter(monkeypatch, _pdf)
    await mm_avatar._FETCH_SLOTS.acquire()
    await mm_avatar._FETCH_SLOTS.acquire()
    await mm_avatar._CONVERT_SLOT.acquire()
    loop = asyncio.get_running_loop()
    loop.call_later(0.05, mm_avatar._FETCH_SLOTS.release)
    loop.call_later(0.05, mm_avatar._FETCH_SLOTS.release)
    loop.call_later(0.05, mm_avatar._CONVERT_SLOT.release)

    r = await _get(logged_in_client, acct)

    assert r.status_code == 200, r.text
    _assert_released()


async def test_a_client_that_left_while_waiting_gets_nothing_converted(
    logged_in_client, session, user_id, monkeypatch, converter_url, log
) -> None:
    async def gone(self) -> bool:
        return True

    monkeypatch.setattr(Request, "is_disconnected", gone)
    acct = await _seed_mm_account(session, user_id)
    upstream: list[httpx.Request] = []
    _patch_upstream(monkeypatch, _upstream_file("a.docx", seen=upstream))

    r = await _get(logged_in_client, acct)

    assert r.status_code == 499
    assert upstream == []
    _assert_released()
    assert _lines(log, "document_preview")[0]["outcome"] == "disconnected"


async def test_a_client_that_left_during_the_fetch_gets_nothing_converted(
    logged_in_client, session, user_id, monkeypatch, converter_url, log
) -> None:
    answers = iter([False, True])

    async def gone_on_the_second_look(self) -> bool:
        return next(answers)

    monkeypatch.setattr(Request, "is_disconnected", gone_on_the_second_look)
    acct = await _seed_mm_account(session, user_id)
    upstream: list[httpx.Request] = []
    _patch_upstream(monkeypatch, _upstream_file("a.docx", seen=upstream))
    seen: list[httpx.Request] = []
    _patch_converter(monkeypatch, _pdf, seen)

    r = await _get(logged_in_client, acct)

    assert r.status_code == 499
    assert len(upstream) == 1
    assert seen == []
    _assert_released()
    assert _lines(log, "document_preview")[0]["outcome"] == "disconnected"


@pytest.mark.parametrize(
    ("upstream_status", "expected"),
    [(401, 401), (404, 404), (500, 502)],
)
async def test_upstream_errors(
    logged_in_client, session, user_id, monkeypatch, converter_url, upstream_status, expected
) -> None:
    acct = await _seed_mm_account(session, user_id)
    _patch_upstream(monkeypatch, lambda req: httpx.Response(upstream_status))

    r = await _get(logged_in_client, acct)

    assert r.status_code == expected
    _assert_released()


async def test_mattermost_unreachable_is_502(
    logged_in_client, session, user_id, monkeypatch, converter_url
) -> None:
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused")

    _patch_upstream(monkeypatch, handler)

    r = await _get(logged_in_client, acct)

    assert r.status_code == 502
    assert r.json()["detail"] == "mattermost unreachable"


async def test_a_trickling_mattermost_runs_into_the_total_deadline(
    logged_in_client, session, user_id, monkeypatch, converter_url, log
) -> None:
    monkeypatch.setattr(mm_avatar, "_PREVIEW_SOURCE_DEADLINE_SECONDS", 0.1)
    acct = await _seed_mm_account(session, user_id)
    sent: list[int] = []

    async def chunks():
        # Every read is quick, so only a deadline over the whole fetch ends this.
        for _ in range(50):
            await asyncio.sleep(0.02)
            sent.append(1)
            yield b"x"

    _patch_upstream(monkeypatch, _upstream_file("traag.docx", content=chunks()))
    seen: list[httpx.Request] = []
    _patch_converter(monkeypatch, _pdf, seen)

    r = await _get(logged_in_client, acct)

    assert r.status_code == 502
    assert r.json()["detail"] == "mattermost unreachable"
    assert len(sent) < 50
    assert seen == []
    _assert_released()
    assert _lines(log, "document_preview")[0]["outcome"] == "http-502"


async def test_a_slow_conversion_runs_into_its_total_deadline(
    logged_in_client, session, user_id, monkeypatch, converter_url
) -> None:
    monkeypatch.setattr(document_preview, "_CONVERT_DEADLINE_SECONDS", 0.1)
    acct = await _seed_mm_account(session, user_id)
    _patch_upstream(monkeypatch, _upstream_file("a.docx"))

    async def pdf():
        yield b"%PDF-1.7"
        for _ in range(50):
            await asyncio.sleep(0.02)
            yield b"x"

    _patch_converter(monkeypatch, lambda req: httpx.Response(200, content=pdf()))

    r = await _get(logged_in_client, acct)

    _assert_problem(r, 504, "timeout")
    _assert_released()


@pytest.mark.parametrize("encoding", ["gzip", "gzip, gzip", "identity, br", "x-unknown"])
async def test_a_compressed_source_is_refused_unread(
    logged_in_client, session, user_id, monkeypatch, converter_url, encoding
) -> None:
    acct = await _seed_mm_account(session, user_id)
    read: list[int] = []

    async def body():
        # A body given as bytes is decoded when the mock builds the response.
        read.append(1)
        yield DOCX

    _patch_upstream(
        monkeypatch,
        _upstream_file("a.docx", content=body(), headers={"content-encoding": encoding}),
    )
    seen: list[httpx.Request] = []
    _patch_converter(monkeypatch, _pdf, seen)

    r = await _get(logged_in_client, acct)

    assert r.status_code == 502
    assert r.json()["detail"] == "mattermost error"
    assert read == []
    assert seen == []


async def test_an_identity_encoding_is_fine(
    logged_in_client, session, user_id, monkeypatch, converter_url
) -> None:
    acct = await _seed_mm_account(session, user_id)
    _patch_upstream(monkeypatch, _upstream_file("a.docx", headers={"content-encoding": "Identity"}))
    _patch_converter(monkeypatch, _pdf)

    r = await _get(logged_in_client, acct)

    assert r.status_code == 200, r.text


@pytest.mark.parametrize(
    "name", ["foto.png", "rapport.pdf", "zonder-extensie", "begroting.xlsx", "oud.xls", "b.ods"]
)
async def test_not_supported_for_what_the_preview_does_not_take(
    logged_in_client, session, user_id, monkeypatch, converter_url, log, name
) -> None:
    acct = await _seed_mm_account(session, user_id)
    _patch_upstream(monkeypatch, _upstream_file(name))
    seen: list[httpx.Request] = []
    _patch_converter(monkeypatch, _pdf, seen)

    r = await _get(logged_in_client, acct)

    _assert_problem(r, 415, "not-supported")
    assert seen == []
    line = _lines(log, "document_preview")[0]
    assert line["ext"] == (document_preview.office_extension(name) or "other")
    assert name not in str(line)


async def test_not_supported_when_upstream_names_no_file(
    logged_in_client, session, user_id, monkeypatch, converter_url
) -> None:
    acct = await _seed_mm_account(session, user_id)
    _patch_upstream(monkeypatch, lambda req: httpx.Response(200, content=DOCX))

    r = await _get(logged_in_client, acct)

    _assert_problem(r, 415, "not-supported")


async def test_too_large_by_content_length_before_reading(
    logged_in_client, session, user_id, monkeypatch, converter_url, log
) -> None:
    acct = await _seed_mm_account(session, user_id)
    huge = str(20 * 1024 * 1024 + 1)
    _patch_upstream(monkeypatch, _upstream_file("groot.docx", headers={"content-length": huge}))
    seen: list[httpx.Request] = []
    _patch_converter(monkeypatch, _pdf, seen)

    r = await _get(logged_in_client, acct)

    _assert_problem(r, 413, "too-large")
    assert seen == []
    assert _lines(log, "document_preview")[0]["size"] == ">20m"


async def test_too_large_while_streaming_without_a_length(
    logged_in_client, session, user_id, monkeypatch, converter_url
) -> None:
    monkeypatch.setattr(document_preview, "MAX_SOURCE_BYTES", 10)
    acct = await _seed_mm_account(session, user_id)

    async def chunks():
        yield b"x" * 6
        yield b"x" * 6

    _patch_upstream(monkeypatch, _upstream_file("groot.docx", content=chunks()))
    seen: list[httpx.Request] = []
    _patch_converter(monkeypatch, _pdf, seen)

    r = await _get(logged_in_client, acct)

    _assert_problem(r, 413, "too-large")
    assert seen == []


@pytest.mark.parametrize(
    ("name", "content", "code"),
    [
        ("rapport.docx", b"<html><body>Hallo</body></html>", "not-a-document"),
        ("rapport.docx", fake_files.xlsx_bytes("devxlsx1"), "not-a-document"),
        ("dia.pptx", DOCX, "not-a-document"),
        ("rapport.docx", b"\x00" * 64, "not-a-document"),
        (
            "rapport.docx",
            cfb(root_entries("EncryptionInfo", "EncryptedPackage")),
            "password-protected",
        ),
    ],
)
async def test_the_gate_refuses_before_the_converter(
    logged_in_client, session, user_id, monkeypatch, converter_url, name, content, code
) -> None:
    acct = await _seed_mm_account(session, user_id)
    _patch_upstream(monkeypatch, _upstream_file(name, content))
    seen: list[httpx.Request] = []
    _patch_converter(monkeypatch, _pdf, seen)

    r = await _get(logged_in_client, acct)

    _assert_problem(r, 422, code)
    assert seen == []
    _assert_released()


@pytest.mark.parametrize(
    ("status", "body", "expected", "code"),
    [
        (400, b"The document 'document.docx' is password-protected.", 422, "password-protected"),
        (400, b"LibreOffice failed", 422, "cannot-convert"),
        (429, b"", 503, "busy"),
        (503, b"", 504, "timeout"),
        (500, b"", 502, "converter-error"),
        (401, b"Unauthorized", 502, "converter-error"),
        (200, b"<html></html>", 502, "converter-error"),
    ],
)
async def test_converter_answers_become_problems(
    logged_in_client,
    session,
    user_id,
    monkeypatch,
    converter_url,
    log,
    status,
    body,
    expected,
    code,
) -> None:
    acct = await _seed_mm_account(session, user_id)
    _patch_upstream(monkeypatch, _upstream_file("a.docx"))
    _patch_converter(monkeypatch, lambda req: httpx.Response(status, content=body))

    r = await _get(logged_in_client, acct)

    _assert_problem(r, expected, code)
    _assert_released()
    line = _lines(log, "document_preview")[0]
    assert line["outcome"] == code
    assert line["converter_status"] == status


@pytest.mark.parametrize(
    ("error", "expected", "code"),
    [
        (httpx.ReadTimeout("slow"), 504, "timeout"),
        (httpx.ConnectError("refused"), 503, "unavailable"),
    ],
)
async def test_converter_transport_failures_become_problems(
    logged_in_client, session, user_id, monkeypatch, converter_url, log, error, expected, code
) -> None:
    acct = await _seed_mm_account(session, user_id)
    _patch_upstream(monkeypatch, _upstream_file("a.docx"))

    def handler(request: httpx.Request) -> httpx.Response:
        raise error

    _patch_converter(monkeypatch, handler)

    r = await _get(logged_in_client, acct)

    _assert_problem(r, expected, code)
    assert _lines(log, "document_preview")[0]["converter_status"] is None


def _assert_page(r: httpx.Response, status: int, message: str) -> str:
    assert r.status_code == status
    assert r.headers["content-type"] == "text/html; charset=utf-8"
    assert r.headers["cache-control"] == "no-store"
    page = r.text
    assert '<html lang="nl">' in page
    assert "<title>Geen voorbeeld</title>" in page
    assert f"<p>{message}</p>" in page
    return page


async def test_a_tab_of_its_own_gets_a_dutch_page_with_the_download(
    logged_in_client, session, user_id, monkeypatch, converter_url
) -> None:
    acct = await _seed_mm_account(session, user_id)
    name = "rapport <script>alert(1)</script>.docx"
    _patch_upstream(monkeypatch, _upstream_file(name, b"<html></html>"))

    r = await _get(logged_in_client, acct, name="rapport.pdf", **{"Sec-Fetch-Dest": "document"})

    page = _assert_page(r, 422, document_preview.MESSAGES["not-a-document"])
    assert "<script" not in page
    assert (
        '<a href="/api/mm/file/abc123/rapport%20%3Cscript%3Ealert%281%29%3C%2Fscript%3E.docx'
        f'?account_id={acct.id}&amp;disposition=attachment">Origineel downloaden</a>'
    ) in page


async def test_the_download_falls_back_on_the_display_name(
    logged_in_client, session, user_id
) -> None:
    acct = await _seed_mm_account(session, user_id)

    r = await _get(logged_in_client, acct, name="rap&port.pdf", **{"Sec-Fetch-Dest": "document"})

    page = _assert_page(r, 404, document_preview.GENERIC_MESSAGE)
    assert f'href="/api/mm/file/abc123/rap%26port.pdf?account_id={acct.id}&amp;' in page


@pytest.mark.parametrize(
    ("upstream_status", "status", "message"),
    [
        (404, 404, document_preview.FILE_GONE_MESSAGE),
        (401, 401, document_preview.GENERIC_MESSAGE),
    ],
)
async def test_a_tab_of_its_own_gets_a_page_for_mattermost_errors_too(
    logged_in_client, session, user_id, monkeypatch, converter_url, upstream_status, status, message
) -> None:
    acct = await _seed_mm_account(session, user_id)
    _patch_upstream(monkeypatch, lambda req: httpx.Response(upstream_status))

    r = await _get(logged_in_client, acct, **{"Sec-Fetch-Dest": "document"})

    page = _assert_page(r, status, message)
    assert "<a " not in page


async def test_a_tab_of_its_own_gets_a_page_when_signed_out(client) -> None:
    r = await client.get(
        f"/api/mm/file/abc123/pdf/a.pdf?account_id={uuid.uuid4()}",
        headers={"Sec-Fetch-Dest": "document"},
    )

    page = _assert_page(r, 401, document_preview.SIGNED_OUT_MESSAGE)
    assert "<a " not in page


async def test_signed_out_stays_json_for_an_embedded_fetch(client) -> None:
    r = await client.get(f"/api/mm/file/abc123/pdf/a.pdf?account_id={uuid.uuid4()}")

    assert r.status_code == 401
    assert r.json() == {"detail": "not authenticated"}


async def test_a_tab_of_its_own_gets_a_page_for_other_refusals_before_the_handler(
    logged_in_client, app_with_session
) -> None:
    from fastapi import HTTPException

    from waggle.api.deps import require_user

    def refuse() -> None:
        raise HTTPException(status_code=500, detail="synthetic dev-user missing")

    app_with_session.dependency_overrides[require_user] = refuse
    r = await logged_in_client.get(
        f"/api/mm/file/abc123/pdf/a.pdf?account_id={uuid.uuid4()}",
        headers={"Sec-Fetch-Dest": "document"},
    )

    _assert_page(r, 500, document_preview.GENERIC_MESSAGE)


@pytest.mark.parametrize("query", ["", "?account_id=", "?account_id=nope"])
async def test_a_tab_of_its_own_gets_a_page_for_a_bad_query(logged_in_client, query) -> None:
    r = await logged_in_client.get(
        f"/api/mm/file/abc123/pdf/a.pdf{query}", headers={"Sec-Fetch-Dest": "document"}
    )

    _assert_page(r, 422, document_preview.GENERIC_MESSAGE)


async def test_a_bad_query_stays_json_for_an_embedded_fetch(logged_in_client) -> None:
    r = await logged_in_client.get("/api/mm/file/abc123/pdf/a.pdf?account_id=")

    assert r.status_code == 422
    assert r.headers["content-type"] == "application/json"


async def test_a_tab_of_its_own_gets_a_page_when_rate_limited(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    from waggle import main

    refusals: list[str] = []
    monkeypatch.setattr(main, "log_security_event", lambda event, **kw: refusals.append(event))
    acct = await _seed_mm_account(session, user_id)
    for _ in range(20):
        assert (await _get(logged_in_client, acct)).status_code == 404

    r = await _get(logged_in_client, acct, **{"Sec-Fetch-Dest": "document"})

    _assert_page(r, 429, document_preview.MESSAGES["rate-limited"])
    assert "retry-after" in r.headers
    assert refusals == ["rate_limit_exceeded"]

    r = await _get(logged_in_client, acct)

    assert r.status_code == 429
    assert r.json() == {"error": "Rate limit exceeded: 20 per 1 minute"}


async def test_an_embedded_fetch_keeps_json(
    logged_in_client, session, user_id, monkeypatch, converter_url
) -> None:
    acct = await _seed_mm_account(session, user_id)
    _patch_upstream(monkeypatch, _upstream_file("a.docx", b"<html></html>"))

    r = await _get(logged_in_client, acct, **{"Sec-Fetch-Dest": "empty"})

    _assert_problem(r, 422, "not-a-document")


@pytest.mark.parametrize(
    ("path", "name", "ext"),
    [
        ("/api/mm/file/abc123", "Begroting 2027.xlsx", "xlsx"),
        ("/api/mm/file/abc123/Begroting.xlsx", "Begroting 2027.xlsx", "xlsx"),
        ("/api/mm/file/abc123", "Notulen.DOCX", "docx"),
    ],
)
async def test_an_office_download_is_logged_without_names(
    logged_in_client, session, user_id, monkeypatch, log, path, name, ext
) -> None:
    acct = await _seed_mm_account(session, user_id)
    _patch_upstream(monkeypatch, _upstream_file(name, b"x" * 2048))

    r = await logged_in_client.get(f"{path}?account_id={acct.id}")

    assert r.status_code == 200
    (line,) = _lines(log, "office_download")
    assert line == {"ext": ext, "size": "<100k"}


async def test_other_downloads_are_not_logged(
    logged_in_client, session, user_id, monkeypatch, log
) -> None:
    acct = await _seed_mm_account(session, user_id)
    _patch_upstream(monkeypatch, _upstream_file("foto.png", b"\x89PNG"))

    r = await logged_in_client.get(f"/api/mm/file/abc123?account_id={acct.id}")

    assert r.status_code == 200
    assert _lines(log, "office_download") == []


@pytest.mark.parametrize(
    ("size", "bucket"),
    [
        (None, "-"),
        (0, "<100k"),
        (100 * 1024, "<1m"),
        (1024 * 1024, "<5m"),
        (5 * 1024 * 1024, "<=20m"),
        (20 * 1024 * 1024, "<=20m"),
        (20 * 1024 * 1024 + 1, ">20m"),
    ],
)
def test_size_buckets(size, bucket) -> None:
    assert mm_avatar._size_bucket(size) == bucket
