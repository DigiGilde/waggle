from __future__ import annotations

import base64
import gzip
import io
import os
import struct
import warnings
import zipfile
import zlib

import pytest

from devtools import fake_files
from tests.office_files import (
    ENCRYPTED_MANIFEST,
    END,
    FIB,
    FREE,
    ODF,
    OOXML_CT,
    PML,
    PRESENTATION_MAIN,
    PRESENTATION_ROOT,
    ROOT,
    STORAGE,
    STREAM,
    STRICT_REL,
    TRANSITIONAL_REL,
    WML,
    WORD_MAIN,
    WORD_ROOT,
    WORKBOOK_MAIN,
    WORKBOOK_ROOT,
    cfb,
    content_types,
    dir_entry,
    odf,
    ooxml,
    patch,
    rels,
    root_entries,
    zip_bytes,
)
from waggle.services import office_sniff
from waggle.services.office_sniff import Family, RejectedError, classify, upload_extension

OFFICE_DOC = f"{TRANSITIONAL_REL}/officeDocument"


def _central_records(data: bytes) -> list[int]:
    offsets, start = [], 0
    while (i := data.find(b"PK\x01\x02", start)) != -1:
        offsets.append(i)
        start = i + 4
    return offsets


@pytest.mark.parametrize(
    ("data", "family"),
    [
        (ooxml(), Family.WORD_OOXML),
        (ooxml(rel_base=STRICT_REL), Family.WORD_OOXML),
        (ooxml(content_type=f"{OOXML_CT}.wordprocessingml.template.main+xml"), Family.WORD_OOXML),
        (ooxml("ppt/presentation.xml", PRESENTATION_MAIN), Family.PRESENTATION_OOXML),
        (
            ooxml("ppt/presentation.xml", f"{OOXML_CT}.presentationml.slideshow.main+xml"),
            Family.PRESENTATION_OOXML,
        ),
        (
            ooxml("ppt/presentation.xml", f"{OOXML_CT}.presentationml.template.main+xml"),
            Family.PRESENTATION_OOXML,
        ),
        (ooxml("xl/workbook.xml", WORKBOOK_MAIN), Family.WORKBOOK),
        (
            ooxml("xl/workbook.xml", "application/vnd.ms-excel.sheet.macroEnabled.main+xml"),
            Family.WORKBOOK,
        ),
        (odf(f"{ODF}.text"), Family.WORD_ODF),
        (odf(f"{ODF}.text-template"), Family.WORD_ODF),
        (odf(f"{ODF}.text", manifest=None), Family.WORD_ODF),
        (odf(f"{ODF}.presentation"), Family.PRESENTATION_ODF),
        (odf(f"{ODF}.presentation-template"), Family.PRESENTATION_ODF),
        (odf(f"{ODF}.spreadsheet"), Family.WORKBOOK),
        (odf(f"{ODF}.spreadsheet-template"), Family.WORKBOOK),
        (odf(f"{ODF}.graphics"), Family.UNKNOWN),
        (odf("text/plain"), Family.UNKNOWN),
        (odf(f"{ODF}.text", manifest=ENCRYPTED_MANIFEST), Family.ENCRYPTED),
        (cfb(root_entries("WordDocument", "1Table")), Family.WORD_OLE),
        (cfb(root_entries("PowerPoint Document", "Current User")), Family.POWERPOINT_OLE),
        (cfb(root_entries("Workbook")), Family.WORKBOOK),
        (cfb(root_entries("Book")), Family.WORKBOOK),
        (cfb(root_entries("EncryptionInfo", "EncryptedPackage")), Family.ENCRYPTED),
        (cfb(root_entries("worddocument")), Family.WORD_OLE),
        (cfb(root_entries("WordDocument"), shift=12), Family.WORD_OLE),
        (cfb(root_entries("WordDocument"), difat_in_sector=True), Family.WORD_OLE),
        # Six streams spill the directory into a second sector.
        (cfb(root_entries("A", "B", "C", "D", "E", "WordDocument")), Family.WORD_OLE),
        (cfb(root_entries("SummaryInformation")), Family.UNKNOWN),
        (cfb(root_entries()), Family.UNKNOWN),
        (cfb(root_entries("WordDocument", "Workbook")), Family.UNKNOWN),
        (b"{\\rtf1\\ansi Hallo}", Family.RTF),
        (b"<!DOCTYPE html><html><body>Hallo</body></html>", Family.UNKNOWN),
        (b"Gewone tekst.", Family.UNKNOWN),
        (b"%PDF-1.7\n", Family.UNKNOWN),
        (b"", Family.UNKNOWN),
        (os.urandom(4096), Family.UNKNOWN),
    ],
)
def test_classify(data: bytes, family: Family) -> None:
    assert classify(data) is family


@pytest.mark.parametrize(
    ("fixture", "family"),
    [
        (fake_files.docx_bytes, Family.WORD_OOXML),
        (fake_files.odt_bytes, Family.WORD_ODF),
        (fake_files.rtf_bytes, Family.RTF),
        (fake_files.pptx_bytes, Family.PRESENTATION_OOXML),
        (fake_files.odp_bytes, Family.PRESENTATION_ODF),
        (fake_files.xlsx_bytes, Family.WORKBOOK),
    ],
)
def test_the_fake_mm_fixtures_pass_as_what_they_are(fixture, family) -> None:
    assert classify(fixture("devfixture1")) is family


@pytest.mark.parametrize(
    ("extension", "data", "upload"),
    [
        ("docx", ooxml(), "docx"),
        ("doc", ooxml(), "docx"),
        ("odt", odf(f"{ODF}.text"), "odt"),
        ("doc", cfb(root_entries("WordDocument")), "doc"),
        ("doc", b"{\\rtf1 Hallo}", "rtf"),
        ("rtf", b"{\\rtf1 Hallo}", "rtf"),
        ("pptx", ooxml("ppt/presentation.xml", PRESENTATION_MAIN), "pptx"),
        ("ppt", cfb(root_entries("PowerPoint Document")), "ppt"),
        ("odp", odf(f"{ODF}.presentation"), "odp"),
        ("pptx", odf(f"{ODF}.presentation"), "odp"),
    ],
)
def test_a_matching_family_uploads_under_what_it_is(extension, data, upload) -> None:
    assert upload_extension(extension, data) == upload


@pytest.mark.parametrize(
    ("extension", "data"),
    [
        ("docx", ooxml("xl/workbook.xml", WORKBOOK_MAIN)),
        ("docx", b"<html><body>Hallo</body></html>"),
        ("docx", os.urandom(2048)),
        ("pptx", ooxml()),
        ("doc", cfb(root_entries("PowerPoint Document"))),
        ("ppt", b"{\\rtf1 Hallo}"),
        ("xlsx", ooxml("xl/workbook.xml", WORKBOOK_MAIN)),
    ],
)
def test_anything_else_is_not_a_document(extension, data) -> None:
    with pytest.raises(RejectedError) as exc:
        upload_extension(extension, data)
    assert exc.value.code == "not-a-document"


@pytest.mark.parametrize(
    "data",
    [
        cfb(root_entries("EncryptionInfo", "EncryptedPackage")),
        odf(f"{ODF}.text", manifest=ENCRYPTED_MANIFEST),
    ],
)
def test_an_encrypted_file_is_password_protected(data) -> None:
    with pytest.raises(RejectedError) as exc:
        upload_extension("docx", data)
    assert exc.value.code == "password-protected"


def test_a_decoy_word_part_next_to_a_workbook_does_not_pass() -> None:
    data = zip_bytes(
        {
            "[Content_Types].xml": content_types(
                overrides={"/word/document.xml": WORD_MAIN, "/xl/workbook.xml": WORKBOOK_MAIN}
            ),
            "_rels/.rels": rels((OFFICE_DOC, "xl/workbook.xml")),
            "xl/workbook.xml": "<w/>",
            "word/document.xml": WORD_ROOT,
        }
    )
    assert classify(data) is Family.WORKBOOK


def test_the_content_type_falls_back_to_the_default_for_the_extension() -> None:
    data = zip_bytes(
        {
            "[Content_Types].xml": content_types(defaults={"xml": WORD_MAIN}),
            "_rels/.rels": rels((OFFICE_DOC, "/word/document.xml")),
            "word/document.xml": WORD_ROOT,
        }
    )
    assert classify(data) is Family.WORD_OOXML


@pytest.mark.parametrize(
    ("main_part", "target"),
    [
        ("word/document.xml", "%77ord/document.xml"),
        ("word/my doc.xml", "word/my%20doc.xml"),
        ("word/document.xml", "word//document.xml"),
        ("word/document.xml", "//word/document.xml"),
        ("word/document.xml", "../word/document.xml"),
        ("word/document.xml", "word/./document.xml"),
        ("word/document.xml", "./word/document.xml"),
        ("word/document.xml", "word/x/../document.xml"),
        ("word/document.xml", "word\\document.xml"),
        ("word/document.xml", "file:///word/document.xml"),
        ("word/document.xml", "word/document.xml?x"),
        ("word/document.xml", "word/document.xml#x"),
        ("word/document.xml", "word/document.xml/"),
        ("word/document.xml", "/"),
        # The part exists, in another letter case than the Target.
        ("word/document.xml", "WORD/DOCUMENT.XML"),
        ("WORD/DOCUMENT.XML", "word/document.xml"),
    ],
)
def test_a_target_that_uri_resolution_could_change_is_unknown(main_part, target) -> None:
    assert classify(ooxml(main_part, target=target)) is Family.UNKNOWN


@pytest.mark.parametrize("name", ["[CONTENT_TYPES].XML", "[content_types].xml", "_RELS/.RELS"])
def test_package_parts_need_their_exact_names(name: str) -> None:
    entries: dict[str, str | bytes] = {
        "[Content_Types].xml": content_types(overrides={"/word/document.xml": WORD_MAIN}),
        "_rels/.rels": rels((OFFICE_DOC, "word/document.xml")),
        "word/document.xml": WORD_ROOT,
    }
    original = next(key for key in entries if key.lower() == name.lower())
    entries[name] = entries.pop(original)
    assert classify(zip_bytes(entries)) is Family.UNKNOWN


@pytest.mark.parametrize(
    "content_type",
    [
        WORD_MAIN.upper(),
        f"{WORD_MAIN}x",
        f" {WORD_MAIN}",
        "text/wordprocessingml",
        "application/vnd.ms-word.document.macroEnabled.main+xml",
        "application/vnd.ms-word.template.macroEnabledTemplate.main+xml",
        "",
    ],
)
def test_only_the_exact_word_content_types_count(content_type: str) -> None:
    assert classify(ooxml(content_type=content_type)) is Family.UNKNOWN


@pytest.mark.parametrize(
    "content_type",
    [
        PRESENTATION_MAIN.upper(),
        "application/vnd.ms-powerpoint.presentation.macroEnabled.main+xml",
        "application/vnd.ms-powerpoint.slideshow.macroEnabled.main+xml",
        "application/vnd.ms-powerpoint.template.macroEnabled.main+xml",
    ],
)
def test_only_the_exact_presentation_content_types_count(content_type: str) -> None:
    data = ooxml("ppt/presentation.xml", content_type)
    assert classify(data) is Family.UNKNOWN
    with pytest.raises(RejectedError):
        upload_extension("pptx", data)


@pytest.mark.parametrize(
    "data",
    [
        # No content type at all for the main part.
        zip_bytes(
            {
                "[Content_Types].xml": content_types(defaults={"rels": "application/xml"}),
                "_rels/.rels": rels((OFFICE_DOC, "word/document.xml")),
                "word/document.xml": WORD_ROOT,
            }
        ),
        # A content type that names no family, and one that names two.
        ooxml(content_type="application/xml"),
        ooxml(content_type="application/vnd.wordprocessingml.spreadsheetml+xml"),
        # No package relationships, none to a main part, two, or an external one.
        zip_bytes({"[Content_Types].xml": content_types(), "word/document.xml": WORD_ROOT}),
        zip_bytes(
            {
                "[Content_Types].xml": content_types(),
                "_rels/.rels": rels((f"{TRANSITIONAL_REL}/thumbnail", "word/document.xml")),
                "word/document.xml": WORD_ROOT,
            }
        ),
        zip_bytes(
            {
                "[Content_Types].xml": content_types(overrides={"/a.xml": WORD_MAIN}),
                "_rels/.rels": rels((OFFICE_DOC, "a.xml"), (OFFICE_DOC, "b.xml")),
                "a.xml": WORD_ROOT,
                "b.xml": WORD_ROOT,
            }
        ),
        zip_bytes(
            {
                "[Content_Types].xml": content_types(),
                "_rels/.rels": rels((OFFICE_DOC, "http://example.org/d.xml", "External")),
            }
        ),
        # An external one next to a good one: LibreOffice may take either.
        zip_bytes(
            {
                "[Content_Types].xml": content_types(overrides={"/word/document.xml": WORD_MAIN}),
                "_rels/.rels": rels(
                    (OFFICE_DOC, "word/document.xml"),
                    (OFFICE_DOC, "http://example.org/d.xml", "External"),
                ),
                "word/document.xml": WORD_ROOT,
            }
        ),
        # The same relationship twice, and one with an unknown mode.
        zip_bytes(
            {
                "[Content_Types].xml": content_types(overrides={"/word/document.xml": WORD_MAIN}),
                "_rels/.rels": rels(
                    (OFFICE_DOC, "word/document.xml"), (OFFICE_DOC, "word/document.xml")
                ),
                "word/document.xml": WORD_ROOT,
            }
        ),
        zip_bytes(
            {
                "[Content_Types].xml": content_types(overrides={"/word/document.xml": WORD_MAIN}),
                "_rels/.rels": rels((OFFICE_DOC, "word/document.xml", "internal")),
                "word/document.xml": WORD_ROOT,
            }
        ),
        # The relationship points at a part the archive does not hold.
        ooxml(target="word/elders.xml"),
    ],
)
def test_an_ooxml_package_without_a_clear_main_part_is_unknown(data) -> None:
    assert classify(data) is Family.UNKNOWN


def test_an_explicitly_internal_relationship_is_fine() -> None:
    data = zip_bytes(
        {
            "[Content_Types].xml": content_types(overrides={"/word/document.xml": WORD_MAIN}),
            "_rels/.rels": rels((OFFICE_DOC, "word/document.xml", "Internal")),
            "word/document.xml": WORD_ROOT,
        }
    )
    assert classify(data) is Family.WORD_OOXML


def _workbook_as(*, overrides, defaults=None, main_xml: str = WORKBOOK_ROOT) -> bytes:
    """A workbook whose content-type table also calls its main part something else."""
    return zip_bytes(
        {
            "[Content_Types].xml": content_types(overrides=overrides, defaults=defaults),
            "_rels/.rels": rels((OFFICE_DOC, "xl/workbook.xml")),
            "xl/workbook.xml": main_xml,
        }
    )


_XML_DEFAULT = [("rels", "application/xml"), ("xml", "application/xml")]


@pytest.mark.parametrize(
    "data",
    [
        # Duplicate Overrides: the gate read the first, LibreOffice the last.
        _workbook_as(
            overrides=[("/xl/workbook.xml", WORD_MAIN), ("/xl/workbook.xml", WORKBOOK_MAIN)]
        ),
        # Two Overrides that agree are refused too: the rule is the count, not the order.
        _workbook_as(
            overrides=[("/xl/workbook.xml", WORD_MAIN), ("/xl/workbook.xml", WORD_MAIN)],
            main_xml=WORD_ROOT,
        ),
        # Case-mismatched Override: LibreOffice misses it and takes the Default.
        _workbook_as(
            overrides=[("/XL/Workbook.xml", WORD_MAIN)],
            defaults=[("rels", "application/xml"), ("xml", WORKBOOK_MAIN)],
        ),
        _workbook_as(
            overrides=[("/XL/Workbook.xml", WORD_MAIN)],
            defaults=[("rels", "application/xml"), ("xml", WORKBOOK_MAIN)],
            main_xml=WORD_ROOT,
        ),
        _workbook_as(overrides=[("/XL/WORKBOOK.XML", WORD_MAIN)], main_xml=WORD_ROOT),
        # A Default whose extension matches only in another letter case.
        _workbook_as(
            overrides=[],
            defaults=[*_XML_DEFAULT, ("XML", WORD_MAIN)],
            main_xml=WORD_ROOT,
        ),
        _workbook_as(overrides=[], defaults=[("XML", WORD_MAIN)], main_xml=WORD_ROOT),
        # Two Defaults for the main part's extension.
        _workbook_as(
            overrides=[], defaults=[("xml", WORD_MAIN), ("xml", WORD_MAIN)], main_xml=WORD_ROOT
        ),
        # LibreOffice matches a Default only after a dot: "ml" is not the extension.
        _workbook_as(overrides=[], defaults=[("ml", WORD_MAIN)], main_xml=WORD_ROOT),
        # The Override names no filter, whatever order LibreOffice reads the Default in.
        _workbook_as(
            overrides=[("/xl/workbook.xml", "application/xml")],
            defaults=[("xml", WORD_MAIN)],
            main_xml=WORD_ROOT,
        ),
    ],
)
def test_a_content_type_table_open_to_two_readings_is_unknown(data: bytes) -> None:
    assert classify(data) is Family.UNKNOWN
    with pytest.raises(RejectedError) as exc:
        upload_extension("docx", data)
    assert exc.value.code == "not-a-document"


def test_an_override_and_a_default_that_agree_are_fine() -> None:
    data = _workbook_as(
        overrides=[("/xl/workbook.xml", WORD_MAIN)],
        defaults=[("rels", "application/xml"), ("xml", WORD_MAIN)],
        main_xml=WORD_ROOT,
    )
    assert classify(data) is Family.WORD_OOXML


_STRICT_WML = "http://purl.oclc.org/ooxml/wordprocessingml/main"
_STRICT_PML = "http://purl.oclc.org/ooxml/presentationml/main"


@pytest.mark.parametrize(
    ("main_part", "content_type", "main_xml", "family"),
    [
        ("word/document.xml", WORD_MAIN, f'<x:document xmlns:x="{WML}"/>', Family.WORD_OOXML),
        ("word/document.xml", WORD_MAIN, f'<document xmlns="{WML}"/>', Family.WORD_OOXML),
        (
            "word/document.xml",
            WORD_MAIN,
            f'<w:document xmlns:w="{_STRICT_WML}" w:conformance="strict"/>',
            Family.WORD_OOXML,
        ),
        (
            "ppt/presentation.xml",
            PRESENTATION_MAIN,
            f'<?xml version="1.0"?>\n<presentation xmlns="{_STRICT_PML}"/>',
            Family.PRESENTATION_OOXML,
        ),
        # Only the start of a large part is read.
        (
            "word/document.xml",
            WORD_MAIN,
            f'<w:document xmlns:w="{WML}"><w:body>'
            + "".join(f"<w:p><w:r><w:t>{i}</w:t></w:r></w:p>" for i in range(20_000))
            + "</w:body></w:document>",
            Family.WORD_OOXML,
        ),
    ],
)
def test_the_main_part_root_fits_its_family(main_part, content_type, main_xml, family) -> None:
    assert classify(ooxml(main_part, content_type, main_xml=main_xml)) is family


@pytest.mark.parametrize(
    ("main_part", "content_type", "main_xml"),
    [
        # A workbook, a presentation or a stranger behind a Word content type.
        ("word/document.xml", WORD_MAIN, WORKBOOK_ROOT),
        ("word/document.xml", WORD_MAIN, PRESENTATION_ROOT),
        ("word/document.xml", WORD_MAIN, "<document/>"),
        ("word/document.xml", WORD_MAIN, f'<w:glossaryDocument xmlns:w="{WML}"/>'),
        ("word/document.xml", WORD_MAIN, f'<p:document xmlns:p="{PML}"/>'),
        ("ppt/presentation.xml", PRESENTATION_MAIN, WORD_ROOT),
        ("ppt/presentation.xml", PRESENTATION_MAIN, WORKBOOK_ROOT),
        # A DOCTYPE before the root, with or without entities.
        ("word/document.xml", WORD_MAIN, f'<!DOCTYPE w:document><w:document xmlns:w="{WML}"/>'),
        (
            "word/document.xml",
            WORD_MAIN,
            f'<!DOCTYPE d [<!ENTITY a "aaaa">]><w:document xmlns:w="{WML}">&a;</w:document>',
        ),
        # Not XML, not UTF-8, empty, or an undeclared prefix.
        ("word/document.xml", WORD_MAIN, "geen xml"),
        ("word/document.xml", WORD_MAIN, '<?xml version="1.0" encoding="UTF-16"?><a/>'),
        ("word/document.xml", WORD_MAIN, "<w:document\0/>"),
        ("word/document.xml", WORD_MAIN, ""),
        ("word/document.xml", WORD_MAIN, "<w:document/>"),
        # A root start tag that does not end inside the prefix the gate reads.
        (
            "word/document.xml",
            WORD_MAIN,
            f'<w:document xmlns:w="{WML}"'
            + "".join(f' xmlns:x{i}="urn:x"' for i in range(5000))
            + "/>",
        ),
    ],
)
def test_a_main_part_whose_root_does_not_fit_is_unknown(main_part, content_type, main_xml) -> None:
    assert classify(ooxml(main_part, content_type, main_xml=main_xml)) is Family.UNKNOWN


def test_a_large_deck_lists_every_part_and_still_counts() -> None:
    slide = "application/vnd.openxmlformats-officedocument.presentationml.slide+xml"
    slides = {f"/ppt/slides/slide{i}.xml": slide for i in range(1, 1001)}
    data = zip_bytes(
        {
            "[Content_Types].xml": content_types(
                overrides={"/ppt/presentation.xml": PRESENTATION_MAIN, **slides}
            ),
            "_rels/.rels": rels((OFFICE_DOC, "ppt/presentation.xml")),
            "ppt/presentation.xml": PRESENTATION_ROOT,
        }
    )
    assert classify(data) is Family.PRESENTATION_OOXML


@pytest.mark.parametrize(
    "rels_xml",
    [
        '<!DOCTYPE r [<!ENTITY a "aaaa">]><Relationships>&a;</Relationships>',
        '<?xml version="1.0" encoding="UTF-16"?><Relationships/>',
        '<?xml version="1.0" encoding="cp037"?><Relationships/>',
        "<Relationships>\0</Relationships>",
        "<Relationships><unclosed></Relationships>",
        "<Relationships>" + "x" * (64 * 1024) + "</Relationships>",
    ],
)
def test_an_unsafe_or_broken_xml_part_is_unknown(rels_xml: str) -> None:
    data = zip_bytes(
        {
            "[Content_Types].xml": content_types(overrides={"/word/document.xml": WORD_MAIN}),
            "_rels/.rels": rels_xml,
            "word/document.xml": WORD_ROOT,
        }
    )
    assert classify(data) is Family.UNKNOWN


def test_an_explicit_utf8_declaration_is_fine() -> None:
    xml = rels((OFFICE_DOC, "word/document.xml")).replace('encoding="UTF-8"', "encoding='utf8'")
    data = zip_bytes(
        {
            "[Content_Types].xml": content_types(overrides={"/word/document.xml": WORD_MAIN}),
            "_rels/.rels": "﻿" + xml,
            "word/document.xml": WORD_ROOT,
        }
    )
    assert classify(data) is Family.WORD_OOXML


_RELS_NS = "http://schemas.openxmlformats.org/package/2006/relationships"
_TYPES_NS = "http://schemas.openxmlformats.org/package/2006/content-types"
_MANIFEST_NS = "urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"
_REL = f'Id="rId1" Type="{OFFICE_DOC}" Target="word/document.xml"'
_OVERRIDE = f'PartName="/word/document.xml" ContentType="{WORD_MAIN}"'
_GOOD_RELS = rels((OFFICE_DOC, "word/document.xml"))
_GOOD_TYPES = content_types(overrides={"/word/document.xml": WORD_MAIN})


@pytest.mark.parametrize(
    ("rels_xml", "types_xml"),
    [
        # A Relationship LibreOffice skips: nested, in another namespace, under another root.
        (f'<Relationships xmlns="{_RELS_NS}"><x><Relationship {_REL}/></x></Relationships>', None),
        (
            f'<Relationships xmlns="{_RELS_NS}"><Relationship xmlns="u" {_REL}/></Relationships>',
            None,
        ),
        (f"<Relationships><Relationship {_REL}/></Relationships>", None),
        (f'<Other xmlns="{_RELS_NS}"><Relationship {_REL}/></Other>', None),
        # The same for an Override.
        (None, f'<Types xmlns="{_TYPES_NS}"><x><Override {_OVERRIDE}/></x></Types>'),
        (None, f"<Types><Override {_OVERRIDE}/></Types>"),
        (None, f'<Other xmlns="{_TYPES_NS}"><Override {_OVERRIDE}/></Other>'),
        # An Override that differs from the Target in letter case only.
        (None, content_types(overrides={"/WORD/DOCUMENT.XML": WORD_MAIN})),
        (None, content_types(overrides={"/word/Document.xml": WORD_MAIN})),
    ],
)
def test_xml_that_libreoffice_reads_differently_is_unknown(rels_xml, types_xml) -> None:
    data = zip_bytes(
        {
            "[Content_Types].xml": types_xml or _GOOD_TYPES,
            "_rels/.rels": rels_xml or _GOOD_RELS,
            "word/document.xml": WORD_ROOT,
        }
    )
    assert classify(data) is Family.UNKNOWN


def test_a_prefixed_package_namespace_and_a_stray_element_are_fine() -> None:
    data = zip_bytes(
        {
            "[Content_Types].xml": f'<t:Types xmlns:t="{_TYPES_NS}"><t:Override {_OVERRIDE}/>'
            '<Extra xmlns="u"/></t:Types>',
            "_rels/.rels": f'<r:Relationships xmlns:r="{_RELS_NS}"><r:Relationship {_REL}/>'
            '<Extra xmlns="u"/></r:Relationships>',
            "word/document.xml": WORD_ROOT,
        }
    )
    assert classify(data) is Family.WORD_OOXML


@pytest.mark.parametrize(
    "data",
    [
        odf(f"{ODF}.text" + " " * 200),
        odf(f"{ODF}.text\n", manifest=None),
        odf(f"{ODF}.Text"),
        odf(f"{ODF}.text-master"),
        odf(f"{ODF}.text-master", manifest=None),
        odf(f"{ODF}.texté".encode()),
        # The manifest gives the root another media type than the mimetype member.
        odf(
            f"{ODF}.text",
            manifest=f'<manifest:manifest xmlns:manifest="{_MANIFEST_NS}">'
            f'<manifest:file-entry manifest:full-path="/" manifest:media-type="{ODF}.text-master"/>'
            "</manifest:manifest>",
        ),
        # mimetype or the manifest in another letter case.
        zip_bytes({"MIMETYPE": f"{ODF}.text", "content.xml": "<doc/>"}),
        zip_bytes(
            {
                "mimetype": f"{ODF}.text",
                "meta-inf/manifest.xml": ENCRYPTED_MANIFEST,
                "content.xml": "<doc/>",
            }
        ),
        odf(f"{ODF}.text", manifest='<!DOCTYPE m SYSTEM "http://example.org/m.dtd"><m/>'),
        # Both package kinds at once: the gate and LibreOffice might pick differently.
        odf(f"{ODF}.text", extra={"[Content_Types].xml": content_types()}),
    ],
)
def test_an_odf_package_that_is_not_clear_is_unknown(data) -> None:
    assert classify(data) is Family.UNKNOWN


def test_a_zip_with_too_many_entries_is_unknown(monkeypatch) -> None:
    monkeypatch.setattr(office_sniff, "_MAX_ENTRIES", 3)
    assert classify(ooxml(extra={"a.xml": "<a/>"})) is Family.UNKNOWN


def test_a_zip_whose_declared_total_is_too_large_is_unknown(monkeypatch) -> None:
    monkeypatch.setattr(office_sniff, "_MAX_TOTAL_UNCOMPRESSED", 64)
    assert classify(ooxml(extra={"pad.bin": b"x" * 100})) is Family.UNKNOWN


def test_a_highly_compressed_member_the_gate_never_reads_is_fine() -> None:
    # A real deck carries a 65 MB EMF at 357:1; the total cap is what bounds it.
    data = ooxml(extra={"word/media/zeros.bin": b"\0" * (2 * 1024 * 1024)})
    assert classify(data) is Family.WORD_OOXML


def test_a_highly_compressed_member_the_gate_reads_is_a_bomb() -> None:
    svg = f'<svg xmlns="{_SVG_NS}">{" " * (2 * 1024 * 1024)}</svg>'
    assert classify(ooxml(extra={"word/media/image1.svg": svg})) is Family.UNKNOWN


def test_a_small_member_may_compress_well() -> None:
    assert classify(ooxml(extra={"word/media/zeros.bin": b"\0" * 1000})) is Family.WORD_OOXML


def test_a_member_whose_declared_size_lies_is_a_bomb() -> None:
    data = ooxml(extra={"word/media/noise.bin": os.urandom(4096)})
    record = _central_records(data)[-1]
    # Central-directory record: the uncompressed size sits at offset 24.
    assert classify(patch(data, record + 24, "<I", 10)) is Family.UNKNOWN


@pytest.mark.parametrize("method", [zipfile.ZIP_BZIP2, zipfile.ZIP_LZMA])
@pytest.mark.parametrize("member", ["_rels/.rels", "word/document.xml", "word/media/a.bin"])
def test_a_member_in_another_compression_method_is_unknown(method: int, member: str) -> None:
    good = {
        "[Content_Types].xml": content_types(overrides={"/word/document.xml": WORD_MAIN}),
        "_rels/.rels": rels((OFFICE_DOC, "word/document.xml")),
        "word/document.xml": WORD_ROOT,
        "word/media/a.bin": b"a",
    }
    assert classify(zip_bytes(good)) is Family.WORD_OOXML
    assert classify(zip_bytes(good, methods={member: method})) is Family.UNKNOWN


def test_a_deflate_member_larger_than_it_declares_is_never_inflated_whole(monkeypatch) -> None:
    xml = rels((OFFICE_DOC, "word/document.xml"))
    data = zip_bytes(
        {
            "[Content_Types].xml": content_types(overrides={"/word/document.xml": WORD_MAIN}),
            "_rels/.rels": xml.replace(
                "<Relationship ", " " * (8 * 1024 * 1024) + "<Relationship ", 1
            ),
            "word/document.xml": WORD_ROOT,
        }
    )
    # Declared 32 KiB, under the cap and loose enough for the size guards; real 8 MiB.
    data = patch(data, _central_records(data)[1] + 24, "<I", 32 * 1024)
    asked: list[int] = []
    real_decompressobj = zlib.decompressobj

    class Spy:
        def __init__(self, *args) -> None:
            self._inner = real_decompressobj(*args)

        def decompress(self, data: bytes, max_length: int = 0) -> bytes:
            asked.append(max_length)
            return self._inner.decompress(data, max_length)

        def __getattr__(self, name: str):
            return getattr(self._inner, name)

    monkeypatch.setattr(zlib, "decompressobj", Spy)

    assert classify(data) is Family.UNKNOWN
    assert asked
    assert 0 < max(asked) <= 64 * 1024 + 1


def test_a_zip_encrypted_member_is_unknown() -> None:
    data = ooxml()
    record = _central_records(data)[0]
    flags = int.from_bytes(data[record + 8 : record + 10], "little")
    assert classify(patch(data, record + 8, "<H", flags | 0x1)) is Family.UNKNOWN


def test_two_members_with_one_name_are_unknown() -> None:
    assert classify(ooxml(extra={"[content_types].xml": content_types()})) is Family.UNKNOWN


def test_two_members_with_the_exact_same_name_are_unknown() -> None:
    buf = io.BytesIO()
    with warnings.catch_warnings(), zipfile.ZipFile(buf, "w") as zf:
        warnings.simplefilter("ignore")
        zf.writestr("[Content_Types].xml", _GOOD_TYPES)
        zf.writestr("_rels/.rels", _GOOD_RELS)
        zf.writestr("word/document.xml", WORKBOOK_ROOT)
        zf.writestr("word/document.xml", WORD_ROOT)
    assert classify(buf.getvalue()) is Family.UNKNOWN


def _stored_docx(media: str = "word/media/a.bin") -> bytes:
    return zip_bytes(
        {
            "[Content_Types].xml": _GOOD_TYPES,
            "_rels/.rels": _GOOD_RELS,
            "word/document.xml": WORD_ROOT,
            media: b"a" * 100,
        },
        method=zipfile.ZIP_STORED,
    )


def _local_offset(data: bytes, record: int) -> int:
    return int.from_bytes(data[record + 42 : record + 46], "little")


def _media_moved(to) -> bytes:
    """The media member's central record pointed at `to(data, its own offset)`."""
    data = _stored_docx()
    records = _central_records(data)
    return patch(data, records[-1] + 42, "<I", to(data, _local_offset(data, records[-1])))


def _media_grown() -> bytes:
    """The media member's compressed size runs on into the central directory."""
    data = _stored_docx()
    return patch(data, _central_records(data)[-1] + 20, "<I", 150)


def _nul_named() -> bytes:
    return _stored_docx("word/media/aZbin").replace(b"aZbin", b"a\0bin")


@pytest.mark.parametrize(
    "data",
    [
        # Two central records share the main part's local entry.
        _media_moved(lambda data, _own: _local_offset(data, _central_records(data)[2])),
        # A local entry past the start of the central directory.
        _media_moved(lambda data, _own: _central_records(data)[0]),
        # A record that points into its local header instead of at it.
        _media_moved(lambda _data, own: own + 1),
        _media_grown(),
        # The local header names another member than the central record.
        _stored_docx().replace(b"word/media/a.bin", b"word/media/b.bin", 1),
        # zipfile cuts the name at the NUL; LibreOffice reads it whole.
        _nul_named(),
    ],
)
def test_members_that_do_not_own_their_bytes_are_unknown(data: bytes) -> None:
    assert classify(_stored_docx()) is Family.WORD_OOXML
    assert classify(data) is Family.UNKNOWN


@pytest.mark.parametrize(
    "data",
    [
        b"PK\x03\x04" + b"\0" * 100,
        ooxml()[:-30],
    ],
)
def test_a_broken_zip_is_unknown(data: bytes) -> None:
    assert classify(data) is Family.UNKNOWN


def test_a_corrupt_member_is_unknown() -> None:
    stored = zip_bytes(
        {
            "[Content_Types].xml": content_types(overrides={"/word/document.xml": WORD_MAIN}),
            "_rels/.rels": rels((OFFICE_DOC, "word/document.xml")),
            "word/document.xml": WORD_ROOT,
        },
        method=zipfile.ZIP_STORED,
    )
    assert classify(stored) is Family.WORD_OOXML
    # Same length, other bytes: the member's CRC no longer matches.
    broken = stored.replace(b'officeDocument" Target', b'officeDocument" Tarxet', 1)
    assert classify(broken) is Family.UNKNOWN


_V3 = 512
_DIR = 2 * _V3  # file offset of sector 1, the first directory sector


def test_only_root_level_streams_count() -> None:
    entries = [
        dir_entry("Root Entry", 5, child=1),
        dir_entry("ObjectPool", STORAGE, child=2),
        dir_entry("WordDocument", STREAM),
    ]
    assert classify(cfb(entries)) is Family.UNKNOWN


def test_left_siblings_are_followed_too() -> None:
    entries = [
        dir_entry("Root Entry", 5, child=1),
        dir_entry("1Table", STREAM, left=2),
        dir_entry("WordDocument", STREAM, start=0, size=len(FIB)),
    ]
    assert classify(cfb(entries)) is Family.WORD_OLE


def _word_cfb(**word) -> bytes:
    """A Word file whose WordDocument entry takes `word` as its start and size.

    The mini stream holds the FIB and is 4096 bytes long, so the file can also
    hold a WordDocument stream that big.
    """
    return cfb(
        [
            dir_entry("Root Entry", ROOT, child=1),
            dir_entry("WordDocument", STREAM, right=2, **word),
            dir_entry("1Table", STREAM),
        ],
        mini_stream=FIB.ljust(4096, b"\0"),
    )


_MINI_AT = 2  # the sector `cfb` puts the mini stream in for a one-sector directory


@pytest.mark.parametrize(
    ("data", "family"),
    [
        (cfb(root_entries("WordDocument")), Family.WORD_OLE),
        # A stream of 4096 bytes or more lives in regular sectors, not the mini stream.
        (_word_cfb(start=_MINI_AT, size=4096), Family.WORD_OLE),
        (_word_cfb(start=1, size=4096), Family.UNKNOWN),
        # The FIB in the second sector of a two-sector mini stream.
        (
            cfb(
                [
                    dir_entry("Root Entry", ROOT, child=1),
                    dir_entry("WordDocument", STREAM, start=_V3 // 64, size=len(FIB)),
                ],
                mini_stream=b"\0" * _V3 + FIB,
            ),
            Family.WORD_OLE,
        ),
        # Word 6/95 opens in Writer too; another magic, a zeroed FIB and no FIB do not.
        (
            cfb(root_entries("WordDocument"), mini_stream=struct.pack("<H", 0xA5DC)),
            Family.WORD_OLE,
        ),
        (
            cfb(root_entries("WordDocument"), mini_stream=struct.pack("<H", 0xA5DB)),
            Family.UNKNOWN,
        ),
        (cfb(root_entries("WordDocument"), mini_stream=b"\0" * 64), Family.UNKNOWN),
        (_word_cfb(start=0, size=1), Family.UNKNOWN),
        (_word_cfb(start=END, size=0), Family.UNKNOWN),
        # Larger than the file, past the end of the mini stream, or a mini stream
        # that claims more than the file holds.
        (_word_cfb(start=_MINI_AT, size=1 << 40), Family.UNKNOWN),
        (_word_cfb(start=4096 // 64, size=64), Family.UNKNOWN),
        (patch(cfb(root_entries("WordDocument")), _DIR + 0x78, "<Q", 1 << 40), Family.UNKNOWN),
        # The mini stream's chain ends before the sector the FIB is in.
        (
            patch(
                cfb(
                    [
                        dir_entry("Root Entry", ROOT, child=1),
                        dir_entry("WordDocument", STREAM, start=_V3 // 64, size=len(FIB)),
                    ],
                    mini_stream=b"\0" * _V3 + FIB,
                ),
                _V3 + 4 * _MINI_AT,
                "<I",
                END,
            ),
            Family.UNKNOWN,
        ),
    ],
)
def test_a_word_stream_must_start_with_the_fib(data: bytes, family: Family) -> None:
    assert classify(data) is family


@pytest.mark.parametrize(
    "other", ["VisioDocument", "Contents", "CONTENTS", "Quill", "MatOST", "Equation Native", "Book"]
)
def test_a_root_another_importer_recognises_is_unknown(other: str) -> None:
    assert classify(cfb(root_entries("WordDocument", "1Table"))) is Family.WORD_OLE
    assert classify(cfb(root_entries("WordDocument", "1Table", other))) is Family.UNKNOWN
    assert classify(cfb(root_entries("PowerPoint Document", other))) is Family.UNKNOWN


def test_a_foreign_storage_counts_too() -> None:
    entries = root_entries("WordDocument", "1Table")
    entries[-1] = dir_entry("1Table", STREAM, right=3)
    entries.append(dir_entry("Quill", STORAGE))
    assert classify(cfb(entries)) is Family.UNKNOWN


def test_two_root_entries_with_one_name_are_unknown() -> None:
    assert classify(cfb(root_entries("WordDocument", "worddocument"))) is Family.UNKNOWN


def _big_word_cfb() -> bytes:
    """130 sectors with the directory at sector 129: past what one FAT sector maps."""
    data = cfb(root_entries("WordDocument"))
    directory = data[_DIR : _DIR + _V3]
    data = data + b"\0" * (_V3 * (129 - len(data) // _V3 + 1)) + directory
    return patch(data, 0x30, "<I", 129)


def _difat_cfb(*, next_difat: int, first_slot: int = 0) -> bytes:
    """The FAT's location in a DIFAT sector (sector 2), whose chain goes on to `next_difat`."""
    data = cfb(root_entries("WordDocument"), difat_in_sector=True)
    data = patch(data, 3 * _V3, "<I", first_slot)
    return patch(data, 3 * _V3 + _V3 - 4, "<I", next_difat)


def test_the_difat_chain_is_not_followed_past_the_declared_fat() -> None:
    assert classify(_difat_cfb(next_difat=2)) is Family.WORD_OLE
    assert classify(_difat_cfb(next_difat=40)) is Family.WORD_OLE


def _patch_entry(index: int, offset: int, fmt: str, *values: int) -> bytes:
    data = cfb(root_entries("WordDocument", "Data"))
    return patch(data, _DIR + index * 128 + offset, fmt, *values)


@pytest.mark.parametrize(
    "data",
    [
        cfb(root_entries("WordDocument"))[:500],
        # A sector shift that is neither 512 nor 4096 bytes.
        patch(cfb(root_entries("WordDocument")), 0x1E, "<H", 10),
        # The header and nothing else.
        cfb(root_entries("WordDocument"))[:_V3],
        # More FAT sectors declared than the file has sectors, or than it lists.
        patch(cfb(root_entries("WordDocument")), 0x2C, "<I", 50),
        patch(cfb(root_entries("WordDocument")), 0x2C, "<I", 2),
        # The directory starts past the end, on a special value, or nowhere.
        patch(cfb(root_entries("WordDocument")), 0x30, "<I", 40),
        patch(cfb(root_entries("WordDocument")), 0x30, "<I", FREE),
        patch(cfb(root_entries("WordDocument")), 0x30, "<I", END),
        # The directory chain loops back on itself.
        patch(cfb(root_entries("WordDocument")), _V3 + 4, "<I", 1),
        # The FAT sector for the directory's next link is not there.
        _big_word_cfb(),
        # The DIFAT chain loops back on itself before it lists the declared FAT.
        patch(_difat_cfb(next_difat=2), 0x2C, "<I", 2),
        # It takes more DIFAT sectors than the declared FAT can need.
        _difat_cfb(next_difat=3, first_slot=FREE) + struct.pack("<128I", 0, *[FREE] * 126, END),
        # A name length that is odd or past the 64-byte field.
        _patch_entry(1, 0x40, "<H", 7),
        _patch_entry(1, 0x40, "<H", 66),
        # A sibling outside the directory, or one that points back.
        _patch_entry(1, 0x48, "<I", 99),
        _patch_entry(2, 0x48, "<I", 1),
    ],
)
def test_a_malformed_compound_file_is_unknown(data: bytes) -> None:
    assert classify(data) is Family.UNKNOWN


def test_a_name_that_is_not_utf16_is_unknown() -> None:
    entries = root_entries("WordDocument")
    entries[1] = dir_entry("", STREAM, raw_name=b"\x00\xd8\x41\x00\0\0", name_length=6)
    assert classify(cfb(entries)) is Family.UNKNOWN


_AFCHUNK = f"{TRANSITIONAL_REL}/aFChunk"
_IMAGE_REL = f"{TRANSITIONAL_REL}/image"


def _docx_with(extra: dict[str, str | bytes], *, types: str | None = None) -> bytes:
    return zip_bytes(
        {
            "[Content_Types].xml": types or _GOOD_TYPES,
            "_rels/.rels": _GOOD_RELS,
            "word/document.xml": WORD_ROOT,
            **extra,
        }
    )


@pytest.mark.parametrize(
    "extra",
    [
        {"word/_rels/document.xml.rels": rels((_AFCHUNK, "afchunk.htm"))},
        {"word/_rels/document.xml.rels": rels((f"{STRICT_REL}/aFChunk", "chunk.htm"))},
        {"word/glossary/_rels/document.xml.rels": rels((_AFCHUNK, "../chunk.htm"))},
        {"word/_rels/document.xml.rels": rels((_IMAGE_REL, "media/a.png"), (_AFCHUNK, "c.mht"))},
        {"word/_rels/document.xml.rels": "<Relationships><unclosed></Relationships>"},
    ],
)
def test_an_alt_chunk_in_any_relationship_part_is_unknown(extra) -> None:
    assert classify(_docx_with(extra)) is Family.UNKNOWN


def test_ordinary_relationship_parts_are_fine() -> None:
    extra = {
        "word/_rels/document.xml.rels": rels((_IMAGE_REL, "media/a.png")),
        "word/media/a.png": b"\x89PNG\r\n\x1a\n",
    }
    assert classify(_docx_with(extra)) is Family.WORD_OOXML


@pytest.mark.parametrize(("bound", "value"), [("_MAX_RELS_PARTS", 1), ("_MAX_RELS_TOTAL", 300)])
def test_relationship_parts_past_their_bounds_are_unknown(monkeypatch, bound, value) -> None:
    data = _docx_with({"word/_rels/document.xml.rels": rels((_IMAGE_REL, "media/a.png"))})
    assert classify(data) is Family.WORD_OOXML
    monkeypatch.setattr(office_sniff, bound, value)
    assert classify(data) is Family.UNKNOWN


_STRICT_W = "http://purl.oclc.org/ooxml/wordprocessingml/main"
_ALT_CHUNK = f'<w:document xmlns:w="{WML}"><w:body><w:altChunk/></w:body></w:document>'


def _word_part(body: str, ns: str = WML) -> str:
    return f'<w:hdr xmlns:w="{ns}">{body}</w:hdr>'


@pytest.mark.parametrize(
    "extra",
    [
        # The relationship's type and the part's name do not matter to LibreOffice.
        {
            "word/document.xml": _ALT_CHUNK,
            "word/_rels/document.xml.rels": rels((_IMAGE_REL, "media/a.png")),
            "word/media/a.png": "<html><body><img src='file:///x.png'></body></html>",
        },
        {"word/document.xml": _ALT_CHUNK},
        {"word/header1.xml": _word_part("<w:p/><w:altChunk/>")},
        {"word/header1.xml": _word_part("<w:altChunk/>", _STRICT_W)},
        {"word/media/a.bin": f'<hdr xmlns="{WML}"><tbl><altChunk/></tbl></hdr>'},
        {"customXml/x": "\ufeff \n<a:b xmlns:a='urn:x'><a:altChunk/></a:b>"},
        # An unbound prefix: LibreOffice's parser reports it and reads on.
        {"word/x.xml": "<r><w:altChunk/></r>"},
        {"word/x.xml": "<r><altChunk/><unclosed></r>"},
        {"word/x.xml": _word_part("<w:altChunk/>").encode("utf-16")},
        # What expat cannot read the way LibreOffice's parser would.
        {"word/x.xml": _word_part("<w:p/>").encode("utf-16-le")},
        {"word/x.xml": _word_part("<w:p/>").encode("utf-16-be")},
        {"word/x.xml": _word_part("<w:p/>").encode("utf-32-le")},
        {"word/x.xml": _word_part("<w:p/>").encode("utf-32-be")},
        {"word/x.xml": b"\x00\x00<\x00"},
        {"word/x.xml": '<?xml version="1.0"?>'.encode("cp037")},
        {"word/x.xml": b'<?xml version="1.0" encoding="ISO-8859-1"?><r/>'},
        {"word/x.xml": b'<?xml version="1.0" encoding="UTF-7"?><r/>'},
        {"word/x.xml": "<r>" + " " * (70 * 1024) + "\x00</r>"},
        {"word/x.xml": '<!DOCTYPE r [<!ENTITY a "<w:altChunk/>">]><r>&a;</r>'},
        {"word/x.xml": "<html><body><p>not closed</body></html>"},
        {"word/x.xml": "<r/>".encode("utf-16") + b"\x00"},
        {"word/x.xml": " " * 600},
        {"word/x.xml": "<"},
    ],
)
def test_an_alt_chunk_element_or_unreadable_xml_in_a_word_package_is_unknown(extra) -> None:
    assert classify(_docx_with(extra)) is Family.UNKNOWN


@pytest.mark.parametrize(
    "extra",
    [
        {"word/header1.xml": _word_part('<w:p w:altChunk="x">altChunk</w:p><w:altChunkPr/>')},
        {"word/x.xml": _word_part("<w:p/>").encode("utf-16")},
        {"word/x.xml": "\ufeff\n <r/>"},
        {"word/x.xml": '<!DOCTYPE r SYSTEM "r.dtd"><r/>'},
        {"word/x.xml": "<r>" + "<a b='c'/>" * 20000 + "</r>"},
        {"word/empty.xml": ""},
        {"word/media/a.png": b"\x89PNG\r\n\x1a\n<w:altChunk/>"},
        {"word/notes.txt": "plain text, then <w:altChunk/>"},
        {"word/fonts/font1.odttf": b"\xff\xd8<w:altChunk/>"},
    ],
)
def test_other_parts_of_a_word_package_are_fine(extra) -> None:
    assert classify(_docx_with(extra)) is Family.WORD_OOXML


def test_a_presentation_is_not_searched_for_alt_chunks() -> None:
    data = ooxml("ppt/presentation.xml", PRESENTATION_MAIN, extra={"ppt/x.xml": "<altChunk/>"})
    assert classify(data) is Family.PRESENTATION_OOXML


def test_the_alt_chunk_search_stops_at_its_total_cap(monkeypatch) -> None:
    data = _docx_with({"word/x.xml": "<r>" + "<a/>" * 50000 + "</r>"})
    assert classify(data) is Family.WORD_OOXML
    monkeypatch.setattr(office_sniff, "_MAX_SCANNED_XML", 100 * 1024)
    assert classify(data) is Family.UNKNOWN


@pytest.mark.parametrize(
    "token",
    ['<a b="{}"/>', "<!--{}-->", "<?pi {}?>", "<{}/>"],
    ids=["attr", "comment", "pi", "name"],
)
def test_one_xml_token_cannot_grow_past_its_cap(monkeypatch, token) -> None:
    # expat buffers an unfinished token whole; text and CDATA it hands on as it reads.
    filler = "x" * (300 * 1024)
    data = _docx_with({"word/x.xml": "<r>" + token.format(filler) + "</r>"})
    text = _docx_with({"word/x.xml": f"<r>{filler}<![CDATA[{filler}]]></r>"})
    assert classify(data) is Family.WORD_OOXML
    monkeypatch.setattr(office_sniff, "_MAX_XML_TOKEN", 200 * 1024)
    assert classify(data) is Family.UNKNOWN
    assert classify(text) is Family.WORD_OOXML


@pytest.mark.parametrize(
    "member",
    ["<r>" + "<a/>" * 5000 + "</r>", "<r>" + '<a b="" c="" d=""/>' * 1250 + "</r>"],
    ids=["elements", "attributes"],
)
def test_elements_and_attributes_are_charged_to_the_scan_budget(monkeypatch, member) -> None:
    # Each costs a callback however few bytes it takes, so bytes alone do not bound the work.
    assert len(member) < 30 * 1024
    monkeypatch.setattr(office_sniff, "_MAX_SCANNED_XML", 100 * 1024)
    assert classify(_docx_with({"word/x.xml": "<r>" + "x" * len(member) + "</r>"})) is (
        Family.WORD_OOXML
    )
    assert classify(_docx_with({"word/x.xml": member})) is Family.UNKNOWN


def test_xml_nesting_has_a_cap() -> None:
    # expat keeps every open element, so depth is memory.
    assert classify(_docx_with({"word/x.xml": "<a>" * 256 + "</a>" * 256})) is Family.WORD_OOXML
    assert classify(_docx_with({"word/x.xml": "<a>" * 257 + "</a>" * 257})) is Family.UNKNOWN


@pytest.mark.parametrize(
    "extra",
    [
        {"word/x.xml": "<r>" + "".join(f"<a{i}/>" for i in range(20)) + "</r>"},
        {"word/x.xml": "<r " + " ".join(f'a{i}=""' for i in range(20)) + "/>"},
        {
            "word/media/a.svg": '<svg xmlns="http://www.w3.org/2000/svg" '
            + " ".join(f'xmlns:p{i}="u"' for i in range(20))
            + "/>"
        },
    ],
    ids=["elements", "attributes", "prefixes"],
)
def test_distinct_xml_names_have_a_cap(monkeypatch, extra) -> None:
    few = {"word/x.xml": "<r><a/><b/></r>", "word/media/b.svg": _svg("<g/>")}
    assert classify(_docx_with(extra)) is Family.WORD_OOXML
    monkeypatch.setattr(office_sniff, "_MAX_XML_NAMES", 10)
    assert classify(_docx_with(few)) is Family.WORD_OOXML
    assert classify(_docx_with(extra)) is Family.UNKNOWN


def test_a_long_tag_cannot_carry_attributes_by_the_thousand() -> None:
    # expat reads a tag only when it is complete, with every attribute at once.
    def long_tag(value: str) -> dict[str, str | bytes]:
        return {"word/x.xml": f'<r a="{value}"/>'}

    assert classify(_docx_with(long_tag("x" * (300 * 1024)))) is Family.WORD_OOXML
    assert classify(_docx_with(long_tag("=" * 20000))) is Family.WORD_OOXML
    assert classify(_docx_with(long_tag("=" * (300 * 1024)))) is Family.UNKNOWN


def test_declarations_without_an_entity_are_refused_too() -> None:
    data = _docx_with({"word/x.xml": "<!DOCTYPE r [<!ELEMENT a ANY>]><r/>"})
    assert classify(data) is Family.UNKNOWN


_SVG_NS = "http://www.w3.org/2000/svg"
_XLINK_NS = "http://www.w3.org/1999/xlink"
_PNG_DATA = "data:image/png;base64,iVBORw0KGgo="


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode()


def _svg(body: str, *, prolog: str = "") -> str:
    return f'{prolog}<svg xmlns="{_SVG_NS}" xmlns:xlink="{_XLINK_NS}">{body}</svg>'


_BENIGN_SVG = _svg(
    '<defs><linearGradient id="g"/></defs>'
    '<style>rect { fill: url("#g") }</style>'
    '<rect fill="url(#g)" style="stroke: url( #g )"/><use xlink:href="#g"/>'
    f'<image href="{_PNG_DATA}"/><image xlink:href="data:image/JPEG;base64,/9j/4AAQ"/>'
    f'<image href="data:image/webp;base64,{_b64(b"RIFF\0\0\0\0WEBPVP8 ")}"/>'
    f'<image href="data:image/gif;base64,\n  {_b64(b"GIF89a")}"/>'
    "<?other pi?><text>&#160;src = here</text>",
    prolog='<?xml version="1.0"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN"'
    ' "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">',
)

_BAD_SVGS = [
    # An SVG behind a raster data URI, a data URI that is not base64, broken base64.
    _svg(f'<image href="data:image/png;base64,{_b64(_svg("<g/>").encode())}"/>'),
    _svg('<image href="data:image/png,abc"/>'),
    _svg('<image href="data:image/png;base64,abc"/>'),
    # A raster signature LibreOffice would not take, or SVG behind a real one.
    _svg(f'<image href="data:image/png;base64,{_b64(b"\x89PNG<svg/>")}"/>'),
    _svg(f'<image href="data:image/gif;base64,{_b64(b"GIF8<svg/>")}"/>'),
    _svg(f'<image href="data:image/bmp;base64,{_b64(b"BM<svg/>")}"/>'),
    _svg(
        '<image href="data:image/png;base64,'
        f'{_b64(b"\x89PNG\r\n\x1a\n" + b"x" * 4000 + b"<svg/>")}"/>'
    ),
    _svg(
        f'<image href="data:image/jpeg;base64,{_b64(b"\xff\xd8\xff<?xml version=1 DOCTYPE svg")}"/>'
    ),
    _svg('<image href="data:image/png;base64,iVBO Rw0K Ggo=!"/>'),
    _svg('<image xlink:href="file:///etc/x.png"/>'),
    _svg('<image xlink:href="file://localhost/etc/x.png"/>'),
    _svg('<image href="https://example.org/x.png"/>'),
    _svg('<image href="x.png"/>'),
    _svg('<image href=" #g"/>'),
    _svg('<image href=""/>'),
    _svg('<image src="file:///x.png"/>'),
    _svg('<image xlink:href="&#102;ile:///etc/x.png"/>'),
    _svg('<rect style="fill: url(file:///x)"/>'),
    _svg("<rect fill=\"url('http://example.org/p')\"/>"),
    _svg("<style>@import url(#g);</style>"),
    _svg("<style><![CDATA[rect { fill: url(file:///x) }]]></style>"),
    _svg("<style>rect { fill: \\75rl(file:///x) }</style>"),
    _svg('<rect style="fill: \\75rl(file:///x)"/>'),
    _svg('<image href="data:image/svg+xml;base64,PHN2Zy8+"/>'),
    _svg('<rect fill="url(data:image/svg+xml,x)"/>'),
    _svg('<image href="file:///x"/>', prolog='<!DOCTYPE svg [<!ENTITY a "x">]>'),
    _svg("", prolog='<?xml-stylesheet href="file:///x.css"?>'),
    _svg("<unclosed>"),
]


@pytest.mark.parametrize("svg", _BAD_SVGS)
@pytest.mark.parametrize("zipped", [False, True])
def test_an_svg_that_reaches_outside_itself_is_unknown(svg: str, zipped: bool) -> None:
    name, content = ("image1.svgz", gzip.compress(svg.encode())) if zipped else ("image1.svg", svg)
    assert classify(ooxml(extra={f"word/media/{name}": content})) is Family.UNKNOWN


@pytest.mark.parametrize(
    ("data", "family"),
    [
        (ooxml(extra={"word/media/image1.svg": _BENIGN_SVG}), Family.WORD_OOXML),
        (ooxml(extra={"word/media/image1.svgz": gzip.compress(_BENIGN_SVG.encode())}), None),
        (
            ooxml(
                "ppt/presentation.xml",
                PRESENTATION_MAIN,
                extra={"ppt/media/image1.svg": _BENIGN_SVG},
            ),
            Family.PRESENTATION_OOXML,
        ),
        (odf(f"{ODF}.text", extra={"Pictures/x.svg": _BENIGN_SVG}), Family.WORD_ODF),
    ],
)
def test_an_svg_that_stays_inside_itself_is_fine(data: bytes, family: Family | None) -> None:
    assert classify(data) is (family or Family.WORD_OOXML)


_FILE_SVG = _svg('<image xlink:href="file:///etc/x.png"/>')
# Past LibreOffice's 8 KiB sniff, so only a name or a declared type gives it away.
_LATE_SVG = f"<!-- {'x' * 9000} -->" + _FILE_SVG


@pytest.mark.parametrize(
    "data",
    [
        ooxml("ppt/presentation.xml", PRESENTATION_MAIN, extra={"ppt/media/image1.svg": _FILE_SVG}),
        odf(f"{ODF}.text", extra={"Pictures/x.svg": _FILE_SVG}),
        odf(f"{ODF}.presentation", extra={"Pictures/x.SVGZ": gzip.compress(_FILE_SVG.encode())}),
        # Content LibreOffice sniffs as SVG, whatever the name says.
        ooxml(extra={"word/media/image1.png": _FILE_SVG}),
        ooxml(extra={"word/media/image1.png": gzip.compress(_FILE_SVG.encode())}),
        ooxml(extra={"word/media/image1.xml": _FILE_SVG}),
        ooxml(extra={"word/media/a.bin": '<?xml version="1.0"?><!DOCTYPE svg>' + _LATE_SVG}),
        # A gzip stream the sniff cannot inflate.
        ooxml(extra={"word/media/image1.png": b"\x1f\x8b" + b"\xff" * 64}),
        # Declared SVG by content type or manifest, under any name.
        _docx_with(
            {"word/media/pic.bin": _LATE_SVG},
            types=content_types(
                overrides={"/word/document.xml": WORD_MAIN, "/word/media/pic.bin": "image/svg+xml"}
            ),
        ),
        _docx_with(
            {"word/media/pic.dat": _LATE_SVG},
            types=content_types(
                overrides={"/word/document.xml": WORD_MAIN},
                defaults=[*_XML_DEFAULT, ("dat", "image/svg+xml")],
            ),
        ),
        odf(
            f"{ODF}.text",
            manifest=f'<manifest:manifest xmlns:manifest="{_MANIFEST_NS}">'
            '<manifest:file-entry manifest:full-path="Pictures/pic"'
            ' manifest:media-type="image/svg+xml"/>'
            "</manifest:manifest>",
            extra={"Pictures/pic": _LATE_SVG},
        ),
    ],
)
def test_an_external_svg_is_found_however_it_is_packaged(data: bytes) -> None:
    assert classify(data) is Family.UNKNOWN


_ODF_NS = (
    'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"'
    ' xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"'
    ' xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"'
    f' xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"'
    f' xmlns:xlink="{_XLINK_NS}"'
)
# Both start with an <svg:...> element, so LibreOffice's sniff calls them SVG.
_ODF_CONTENT = (
    f'<?xml version="1.0" encoding="UTF-8"?><office:document-content {_ODF_NS}>'
    "<office:body><office:text><draw:frame><svg:title>Logo</svg:title>"
    "<svg:desc>Het logo</svg:desc>"
    '<draw:image xlink:href="Pictures/a.png" xlink:type="simple"/>'
    '<draw:image xlink:href="Object 1/content.xml"/>'
    "</draw:frame></office:text></office:body></office:document-content>"
)
_ODF_STYLES = (
    f'<?xml version="1.0" encoding="UTF-8"?><office:document-styles {_ODF_NS}>'
    '<office:font-face-decls><style:font-face style:name="Liberation">'
    '<svg:font-face-src><svg:font-face-uri xlink:href="Fonts/a.ttf" xlink:type="simple"/>'
    "</svg:font-face-src></style:font-face></office:font-face-decls>"
    '<office:styles><svg:linearGradient svg:id="g" xlink:href="#h"/></office:styles>'
    "</office:document-styles>"
)


def test_odf_document_parts_with_svg_elements_are_fine() -> None:
    assert b"<svg" in _ODF_CONTENT.encode()[:256] + _ODF_STYLES.encode()[:1024]
    data = odf(f"{ODF}.text", extra={"content.xml": _ODF_CONTENT, "styles.xml": _ODF_STYLES})
    assert classify(data) is Family.WORD_ODF


_PAD = f"<!-- {'x' * 9000} -->"
_FILE_IMAGE = '<image xlink:href="file:///etc/x.png"/>'


@pytest.mark.parametrize(
    "xml",
    [
        # "<svg" in the sniffed head, the real svg root past it.
        f'<?xml version="1.0"?><!-- <svgx -->{_PAD}<svg xmlns="{_SVG_NS}">{_FILE_IMAGE}</svg>',
        f'<?xml version="1.0"?><!DOCTYPE svg>{_PAD}<svg>{_FILE_IMAGE}</svg>',
        (
            f'<?xml version="1.0"?><!-- <svg:desc -->{_PAD}'
            '<svg:svg><svg:image xlink:href="file:///etc/x.png"/></svg:svg>'
        ),
        # svgio decomposes an image whatever its parent is.
        f"<r><!-- <svg -->{_FILE_IMAGE}</r>",
        "<r><!-- <svg --><svg:image href='http://example.org/a.png'/></r>",
        "<svg><filter><feImage xlink:href='file:///etc/x.png'/></filter></svg>",
        # svgio matches names case-sensitively; the gate does not.
        "<svg><Image href='x.png'/></svg>",
        # An entity svgio would expand, and XML it cannot parse.
        '<!DOCTYPE svg [<!ENTITY a "file:///x">]><svg/>',
        "<svg><unclosed></svg>",
    ],
)
@pytest.mark.parametrize("zipped", [False, True])
def test_an_xml_part_libreoffice_sniffs_as_svg_is_checked_like_svgio(xml, zipped) -> None:
    content = gzip.compress(xml.encode()) if zipped else xml
    assert classify(ooxml(extra={"word/media/x.xml": content})) is Family.UNKNOWN


def test_an_xml_part_sniffed_as_svg_with_only_local_images_is_fine() -> None:
    xml = "<svg><image href='#a'/><a href='http://example.org'/><x:image href='x.png'/></svg>"
    assert classify(ooxml(extra={"word/media/x.xml": xml})) is Family.WORD_OOXML


def test_a_reference_split_across_read_chunks_is_still_found() -> None:
    lead = f'<svg xmlns="{_SVG_NS}"><desc>'
    pad = "x" * (64 * 1024 - len(lead) - len('</desc><image href="fi'))
    svg = f'{lead}{pad}</desc><image href="file:///etc/x.png"/></svg>'
    assert svg.encode().index(b"file:") < 64 * 1024 < svg.encode().index(b"file:") + 5
    data = zip_bytes(
        {
            "[Content_Types].xml": _GOOD_TYPES,
            "_rels/.rels": _GOOD_RELS,
            "word/document.xml": WORD_ROOT,
            "word/media/image1.svg": svg,
        },
        method=zipfile.ZIP_STORED,
    )
    assert classify(data) is Family.UNKNOWN


def _svgz(svg: str) -> bytes:
    return gzip.compress(svg.encode())


def test_a_value_with_many_references_is_checked_one_by_one() -> None:
    many = "url(#g) " * 5000
    assert classify(ooxml(extra={"word/media/a.svg": _svg(f'<rect fill="{many}"/>')})) is (
        Family.WORD_OOXML
    )
    for bad in (f"{many}url(file:///x)", f"url(x.png) {many}"):
        data = ooxml(extra={"word/media/a.svg": _svg(f'<rect fill="{bad}"/>')})
        assert classify(data) is Family.UNKNOWN


def test_a_raster_data_uri_is_judged_by_a_bounded_window() -> None:
    png = base64.encodebytes(b"\x89PNG\r\n\x1a\n" + os.urandom(64 * 1024)).decode()
    assert "\n" in png
    wrapped = _svg(f'<image href="data:image/png;base64,{png}"/>')
    assert classify(ooxml(extra={"word/media/a.svg": wrapped})) is Family.WORD_OOXML
    # Padding that would push the payload out of the window is refused, not skipped.
    padded = _svg(f'<image href="data:image/png;base64,{" " * 30000}{png}"/>')
    assert classify(ooxml(extra={"word/media/a.svg": padded})) is Family.UNKNOWN


def test_a_style_element_cannot_grow_past_its_cap(monkeypatch) -> None:
    svg = _svg(f"<style>{'rect { fill: url(#g) } ' * 200}</style><style>a{{}}</style>")
    data = ooxml(extra={"word/media/a.svg": svg})
    assert classify(data) is Family.WORD_OOXML
    monkeypatch.setattr(office_sniff, "_MAX_SVG_STYLE", 1024)
    assert classify(data) is Family.UNKNOWN


def test_a_large_svgz_is_read_in_bounded_pieces() -> None:
    # Hex noise inflates about 2:1, so each read chunk leaves an unconsumed tail.
    noise = os.urandom(200 * 1024).hex()
    benign = _svg(f"<desc>{noise}</desc>")
    bad = _svg(f'<desc>{noise}</desc><image href="file:///x"/>')
    assert classify(ooxml(extra={"word/media/a.svgz": _svgz(benign)})) is Family.WORD_OOXML
    assert classify(ooxml(extra={"word/media/a.svgz": _svgz(bad)})) is Family.UNKNOWN


@pytest.mark.parametrize(
    "content",
    [
        # Truncated, or trailed by bytes that are not part of the gzip stream.
        _svgz(_BENIGN_SVG)[:-12],
        _svgz(_BENIGN_SVG) + b"trailing",
        # An svgz that inflates past the ratio the gate allows.
        _svgz(_svg(" " * (2 * 1024 * 1024))),
    ],
)
def test_a_broken_or_inflating_svgz_is_unknown(content: bytes) -> None:
    assert classify(ooxml(extra={"word/media/a.svgz": content})) is Family.UNKNOWN


def test_svg_scanning_stops_at_the_total_cap(monkeypatch) -> None:
    content = _svgz(_svg(f"<desc>{os.urandom(32 * 1024).hex()}</desc>"))
    data = ooxml(extra={"word/media/a.svgz": content})
    assert classify(data) is Family.WORD_OOXML
    monkeypatch.setattr(office_sniff, "_MAX_SCANNED_XML", len(content) + 8 * 1024)
    assert classify(data) is Family.UNKNOWN


def test_svgz_inflation_stops_at_the_first_piece_over_budget(monkeypatch) -> None:
    # 20 MiB of spaces fit in one 64 KiB read chunk; nothing past the budget is inflated.
    data = ooxml(extra={"word/media/a.svgz": _svgz(_svg(" " * (20 * 1024 * 1024)))})
    budget = 1024 * 1024
    monkeypatch.setattr(office_sniff, "_MAX_RATIO", 10**9)
    monkeypatch.setattr(office_sniff, "_MAX_SCANNED_XML", budget)
    gunzipped: list[int] = []
    real_decompressobj = zlib.decompressobj

    class Spy:
        def __init__(self, *args) -> None:
            self._inner = real_decompressobj(*args)
            self._gzip = args[:1] == (16 + zlib.MAX_WBITS,)

        def decompress(self, data: bytes, max_length: int = 0) -> bytes:
            out = self._inner.decompress(data, max_length)
            if self._gzip:
                gunzipped.append(len(out))
            return out

        def __getattr__(self, name: str):
            return getattr(self._inner, name)

    monkeypatch.setattr(zlib, "decompressobj", Spy)

    assert classify(data) is Family.UNKNOWN
    # The root element is charged to the budget too, so it runs out a little early.
    assert budget - 1024 < sum(gunzipped) <= budget + 2 * 64 * 1024


_CHUNK_DOCX = ooxml(extra={"word/x.xml": "<altChunk/>"})
_SVG_DOCX = ooxml(extra={"word/media/a.svg": _svg('<image href="file:///x"/>')})
_WORKBOOK = ooxml("xl/workbook.xml", WORKBOOK_MAIN)


def _embedding(inner: bytes, levels: int = 1) -> bytes:
    for _ in range(levels):
        inner = ooxml(extra={"word/embeddings/a.docx": inner})
    return inner


@pytest.mark.parametrize("inner", [_CHUNK_DOCX, _SVG_DOCX], ids=["altChunk", "svg"])
@pytest.mark.parametrize(
    ("outer", "family"),
    [
        (lambda inner: ooxml(extra={"word/media/a.png": inner}), Family.WORD_OOXML),
        (
            lambda inner: ooxml(
                "ppt/presentation.xml", PRESENTATION_MAIN, extra={"ppt/embeddings/a.bin": inner}
            ),
            Family.PRESENTATION_OOXML,
        ),
        (lambda inner: odf(f"{ODF}.text", extra={"Object 1": inner}), Family.WORD_ODF),
        (lambda inner: _embedding(inner, 3), Family.WORD_OOXML),
    ],
    ids=["docx", "pptx", "odt", "three-deep"],
)
def test_an_embedded_package_gets_the_reference_checks_too(outer, family, inner) -> None:
    assert classify(outer(_WORKBOOK)) is family
    assert classify(outer(inner)) is Family.UNKNOWN


_DOTTED_SVG_DOCX = _docx_with(
    {"word/media/pic.a.dat": _LATE_SVG},
    types=content_types(
        overrides={"/word/document.xml": WORD_MAIN},
        defaults=[*_XML_DEFAULT, ("a.dat", "image/svg+xml")],
    ),
)
_SVG_MANIFEST = (
    f'<manifest:manifest xmlns:manifest="{_MANIFEST_NS}">'
    '<manifest:file-entry manifest:full-path="Pictures/pic" manifest:media-type="image/svg+xml"/>'
    "</manifest:manifest>"
)


@pytest.mark.parametrize(
    "inner",
    [
        _docx_with(
            {"word/media/pic.bin": _LATE_SVG},
            types=content_types(
                overrides={"/word/document.xml": WORD_MAIN, "/word/media/pic.bin": "image/svg+xml"}
            ),
        ),
        _docx_with(
            {"word/media/pic.dat": _LATE_SVG},
            types=content_types(
                overrides={"/word/document.xml": WORD_MAIN},
                defaults=[*_XML_DEFAULT, ("dat", "image/svg+xml")],
            ),
        ),
        odf(f"{ODF}.text", manifest=_SVG_MANIFEST, extra={"Pictures/pic": _LATE_SVG}),
        _DOTTED_SVG_DOCX,
        # Content types LibreOffice would not find, or that the gate cannot read.
        zip_bytes({"[content_types].xml": content_types()}),
        zip_bytes({"[Content_Types].xml": "<Types><a><b/></a></Types>"}),
    ],
    ids=["override", "default", "manifest", "dotted-default", "other-case", "unreadable"],
)
def test_an_embedded_package_declares_its_own_svg(inner: bytes) -> None:
    assert classify(_embedding(inner)) is Family.UNKNOWN


def test_a_default_extension_with_a_dot_matches_by_suffix() -> None:
    assert classify(_DOTTED_SVG_DOCX) is Family.UNKNOWN


def test_too_many_svg_extensions_are_refused(monkeypatch) -> None:
    types = content_types(
        overrides={"/word/document.xml": WORD_MAIN},
        defaults=[*_XML_DEFAULT, ("a", "image/svg+xml"), ("b", "image/svg+xml")],
    )
    assert classify(_docx_with({}, types=types)) is Family.WORD_OOXML
    monkeypatch.setattr(office_sniff, "_MAX_SVG_EXTENSIONS", 1)
    assert classify(_docx_with({}, types=types)) is Family.UNKNOWN


def test_an_embedded_zip_that_is_no_document_passes() -> None:
    assert classify(_embedding(zip_bytes({"notes.txt": "x"}))) is Family.WORD_OOXML


def test_packages_are_not_followed_more_than_three_deep() -> None:
    assert classify(_embedding(_WORKBOOK, 3)) is Family.WORD_OOXML
    assert classify(_embedding(_WORKBOOK, 4)) is Family.UNKNOWN


@pytest.mark.parametrize(
    "member",
    [b"PK, but not a zip", zip_bytes({"a": "x"}, method=zipfile.ZIP_BZIP2)],
    ids=["not-a-zip", "unguarded-method"],
)
def test_an_embedded_package_the_gate_cannot_read_is_unknown(member: bytes) -> None:
    assert classify(ooxml(extra={"word/embeddings/a.bin": member})) is Family.UNKNOWN


def test_embedded_packages_share_one_size_cap(monkeypatch) -> None:
    data = ooxml(extra={"word/a.docx": _WORKBOOK, "word/b.docx": _WORKBOOK})
    assert classify(data) is Family.WORD_OOXML
    monkeypatch.setattr(office_sniff, "_MAX_EMBEDDED", len(_WORKBOOK) + 1)
    assert classify(data) is Family.UNKNOWN


def test_embedded_packages_share_one_entry_cap(monkeypatch) -> None:
    two = {"word/a.docx": _WORKBOOK, "word/b.docx": _WORKBOOK}
    monkeypatch.setattr(office_sniff, "_MAX_ENTRIES", 8)
    assert classify(ooxml(extra=two)) is Family.WORD_OOXML
    assert classify(ooxml(extra={**two, "word/c.docx": _WORKBOOK})) is Family.UNKNOWN


def test_embedded_packages_share_one_scan_cap(monkeypatch) -> None:
    inner = ooxml(
        "xl/workbook.xml", WORKBOOK_MAIN, extra={"xl/x.xml": "<r>" + "<a/>" * 15000 + "</r>"}
    )
    monkeypatch.setattr(office_sniff, "_MAX_SCANNED_XML", 800 * 1024)
    assert classify(ooxml(extra={"word/a.xlsx": inner})) is Family.WORD_OOXML
    assert classify(ooxml(extra={"word/a.xlsx": inner, "word/b.xlsx": inner})) is Family.UNKNOWN
