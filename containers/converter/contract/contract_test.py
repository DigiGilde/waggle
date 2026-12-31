#!/usr/bin/env python3
"""Contract test for the Waggle document converter image.

Asserts what the converter does, not how it is configured: auth, the routes it
refuses, the egress and local-file reads it blocks, the macros it does not run,
the request the backend sends, and recovery from a hostile file. Standard
library only: the image has no Python, so contract/Containerfile lays one over
it for the test.

Run it inside the converter's container, or the checks prove nothing: the
canary listener this script opens must share a loopback with LibreOffice, and
the marker files a filesystem.

  CI:    buildah run "$ctr" -- /opt/python/bin/python3 contract_test.py -- "${image_cmd[@]}"
  local: just converter-contract   (podman exec into a running container)

Credentials default to GOTENBERG_API_BASIC_AUTH_USERNAME/_PASSWORD, which the
converter itself reads, so inside the container no arguments are needed.
"""

import argparse
import base64
import http.client
import http.server
import io
import json
import os
import re
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import uuid
import zipfile
import zlib

CONVERT = "/forms/libreoffice/convert"
BACKEND_MAX_BYTES = 20 * 1024 * 1024
BODY_LIMIT = 21_000_000
START_REFUSAL_LIMIT = 5


XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships"
DOC_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
P = "http://schemas.openxmlformats.org/presentationml/2006/main"
A = "http://schemas.openxmlformats.org/drawingml/2006/main"
ODF_OFFICE = "urn:oasis:names:tc:opendocument:xmlns:office:1.0"
ODF_TEXT = "urn:oasis:names:tc:opendocument:xmlns:text:1.0"
ODF_DRAW = "urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"
ODF_SVG = "urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"
ODF_MANIFEST = "urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"
WP = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
PIC = "http://schemas.openxmlformats.org/drawingml/2006/picture"
XLINK = "http://www.w3.org/1999/xlink"

# Leak detection reads the glyphs a PDF's fonts map to, so these characters must
# appear in no fixture's own text, field code or URL. /proc/self/environ always
# carries "_" and "=".
MARKER_TEXT = "QZJ_QZJ=QZJ"
FILES = "/tmp/waggle-contract-files"
# LibreOffice's own frame and OLE placeholders are 32x32.
MARKER_SIZE = (11, 7)
PICTURE_TYPES = {"png": "image/png", "svg": "image/svg+xml"}


def _zip(parts: list[tuple[str, str]], stored_first: bool = False) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for i, (name, data) in enumerate(parts):
            kind = zipfile.ZIP_STORED if stored_first and i == 0 else zipfile.ZIP_DEFLATED
            z.writestr(name, data, compress_type=kind)
    return buf.getvalue()


def _rels(*rels: tuple[str, str, str]) -> str:
    body = "".join(
        f'<Relationship Id="{i}" Type="{DOC_REL}/{t}" Target="{target}"'
        + (' TargetMode="External"/>' if "://" in target else "/>")
        for i, t, target in rels
    )
    return f'{XML}<Relationships xmlns="{PKG_REL}">{body}</Relationships>'


def _types(overrides: dict[str, str], defaults: dict[str, str] | None = None) -> str:
    d = {
        "rels": "application/vnd.openxmlformats-package.relationships+xml",
        "xml": "application/xml",
    }
    d.update(defaults or {})
    body = "".join(f'<Default Extension="{e}" ContentType="{c}"/>' for e, c in d.items())
    body += "".join(f'<Override PartName="{p}" ContentType="{c}"/>' for p, c in overrides.items())
    return f'{XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">{body}</Types>'


def png(size: tuple[int, int] = MARKER_SIZE) -> bytes:
    def chunk(kind: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
        )

    width, height = size
    raw = (b"\0" + b"\xff\x00\x00" * width) * height
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(raw))
        + chunk(b"IEND", b"")
    )


def svg(*hrefs: str) -> bytes:
    images = "".join(
        f'<image xlink:href="{h}" x="{i * 10}" width="10" height="10"/>'
        for i, h in enumerate(hrefs)
    )
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="{XLINK}" width="40" height="10">'
        f"{images}</svg>"
    ).encode()


def _docx_picture(n: int, rel_id: str, attr: str) -> str:
    return (
        '<w:p><w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="914400"/>'
        f'<wp:docPr id="{n}" name="Picture {n}"/><a:graphic><a:graphicData uri="{PIC}">'
        f'<pic:pic><pic:nvPicPr><pic:cNvPr id="{n}" name="picture.png"/><pic:cNvPicPr/></pic:nvPicPr>'
        f'<pic:blipFill><a:blip r:{attr}="{rel_id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>'
        '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="914400"/></a:xfrm>'
        '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>'
        "</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>"
    )


def _docx_field(instr: str) -> str:
    runs = [
        '<w:fldChar w:fldCharType="begin"/>',
        f'<w:instrText xml:space="preserve"> {instr} </w:instrText>',
        '<w:fldChar w:fldCharType="separate"/>',
        "<w:t>cached</w:t>",
        '<w:fldChar w:fldCharType="end"/>',
    ]
    return "<w:p>" + "".join(f"<w:r>{r}</w:r>" for r in runs) + "</w:p>"


def docx(
    alt_chunk_html: str | None = None,
    text: str = "Converter contract test.",
    fields: tuple[str, ...] = (),
    linked_pictures: tuple[str, ...] = (),
    picture: tuple[str, bytes] | None = None,
    alt_chunk_rel: str = "aFChunk",
    embedded: bytes | None = None,
    ole_object: bytes | None = None,
    prog_id: str = "Word.Document.12",
) -> bytes:
    ooxml = "application/vnd.openxmlformats-officedocument.wordprocessingml"
    body = (
        '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Contract</w:t></w:r></w:p>'
        f"<w:p><w:r><w:t>{text}</w:t></w:r></w:p>"
    )
    parts = [("_rels/.rels", _rels(("rId1", "officeDocument", "word/document.xml")))]
    rels = []
    if alt_chunk_html is not None:
        body += '<w:altChunk r:id="rIdAlt"/>'
        rels.append(("rIdAlt", alt_chunk_rel, "chunk.html"))
        parts.append(("word/chunk.html", alt_chunk_html))
    body += "".join(_docx_field(f) for f in fields)
    for n, target in enumerate(linked_pictures, 10):
        rels.append((f"rId{n}", "image", target))
        body += _docx_picture(n, f"rId{n}", "link")
    if picture is not None:
        rels.append(("rId9", "image", f"media/image1.{picture[0]}"))
        parts.append((f"word/media/image1.{picture[0]}", picture[1]))
        body += _docx_picture(9, "rId9", "embed")
    if embedded is not None or ole_object is not None:
        kind, name = ("package", "inner.docx") if embedded is not None else ("oleObject", "ole.bin")
        # LibreOffice loads the object only when it has a preview picture.
        rels += [("rIdObj", kind, f"embeddings/{name}"), ("rIdPrev", "image", "media/p.png")]
        parts += [
            (f"word/embeddings/{name}", embedded if embedded is not None else ole_object),
            ("word/media/p.png", png((5, 5))),
        ]
        body += (
            '<w:p><w:r><w:object w:dxaOrig="4000" w:dyaOrig="3000">'
            '<v:shape id="_x0000_i1025" style="width:200pt;height:150pt" o:ole="">'
            '<v:imagedata r:id="rIdPrev" o:title=""/></v:shape>'
            f'<o:OLEObject Type="Embed" ProgID="{prog_id}" ShapeID="_x0000_i1025"'
            ' DrawAspect="Content" ObjectID="_1234567890" r:id="rIdObj"/></w:object></w:r></w:p>'
        )
    if rels:
        parts.append(("word/_rels/document.xml.rels", _rels(*rels)))
    ns = (
        f'xmlns:w="{W}" xmlns:r="{DOC_REL}" xmlns:wp="{WP}" xmlns:a="{A}" xmlns:pic="{PIC}"'
        ' xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"'
    )
    parts.append(
        ("word/document.xml", f"{XML}<w:document {ns}><w:body>{body}</w:body></w:document>")
    )
    types = _types(
        {"/word/document.xml": f"{ooxml}.document.main+xml"},
        {
            "html": "text/html",
            "docx": f"{ooxml}.document",
            "bin": "application/vnd.openxmlformats-officedocument.oleObject",
            **PICTURE_TYPES,
        },
    )
    return _zip([("[Content_Types].xml", types), *parts])


def _odf(
    mimetype: str,
    office_body: str,
    extra_ns: str = "",
    head: str = "",
    files: tuple[tuple[str, str, bytes | str], ...] = (),
) -> bytes:
    entries = "".join(
        f'<manifest:file-entry manifest:full-path="{n}" manifest:media-type="{t}"/>'
        for n, t, _ in files
    )
    manifest = (
        f'{XML}<manifest:manifest xmlns:manifest="{ODF_MANIFEST}" manifest:version="1.2">'
        f'<manifest:file-entry manifest:full-path="/" manifest:media-type="{mimetype}"/>'
        '<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>'
        f"{entries}</manifest:manifest>"
    )
    content = (
        f'{XML}<office:document-content xmlns:office="{ODF_OFFICE}" xmlns:text="{ODF_TEXT}"{extra_ns}'
        f' office:version="1.2">{head}<office:body>{office_body}</office:body></office:document-content>'
    )
    return _zip(
        [
            ("mimetype", mimetype),
            ("META-INF/manifest.xml", manifest),
            ("content.xml", content),
            *((n, d) for n, _, d in files),
        ],
        stored_first=True,
    )


def odt(
    paragraphs: str = "<text:p>Converter contract test.</text:p>",
    head: str = "",
    files: tuple[tuple[str, str, bytes | str], ...] = (),
) -> bytes:
    ns = (
        f' xmlns:draw="{ODF_DRAW}" xmlns:svg="{ODF_SVG}" xmlns:xlink="{XLINK}"'
        ' xmlns:script="urn:oasis:names:tc:opendocument:xmlns:script:1.0"'
        ' xmlns:ooo="http://openoffice.org/2004/office" xmlns:dom="http://www.w3.org/2001/xml-events"'
    )
    return _odf(
        "application/vnd.oasis.opendocument.text",
        f'<office:text><text:h text:outline-level="1">Contract</text:h>{paragraphs}</office:text>',
        ns,
        head,
        files,
    )


def odt_frame(n: int, href: str, kind: str = "image") -> str:
    link = f'xlink:href="{href}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"'
    return (
        f'<text:p><draw:frame draw:name="frame{n}" text:anchor-type="as-char"'
        f' svg:width="4cm" svg:height="2cm"><draw:{kind} {link}/></draw:frame></text:p>'
    )


def odt_picture(ext: str, data: bytes) -> bytes:
    name = f"Pictures/picture.{ext}"
    return odt(odt_frame(1, name), files=((name, PICTURE_TYPES[ext], data),))


def odt_section(n: int, href: str) -> str:
    return (
        f'<text:section text:name="section{n}"><text:section-source xlink:href="{href}"'
        ' xlink:type="simple"/><text:p>cached</text:p></text:section>'
    )


def odt_onload_macro(flag_path: str) -> bytes:
    """Basic in the document, bound to the load events, that writes flag_path."""
    lib = "http://openoffice.org/2000/library"
    code = (
        f'Sub Main\n  Open "{flag_path}" For Output As #1\n  Print #1, "ran"\n  Close #1\nEnd Sub\n'
    )
    files = (
        (
            "Basic/script-lc.xml",
            "text/xml",
            f'{XML}<library:libraries xmlns:library="{lib}" xmlns:xlink="{XLINK}">'
            '<library:library library:name="Standard" library:link="false"/></library:libraries>',
        ),
        (
            "Basic/Standard/script-lb.xml",
            "text/xml",
            f'{XML}<library:library xmlns:library="{lib}" library:name="Standard"'
            ' library:readonly="false" library:passwordprotected="false">'
            '<library:element library:name="Module1"/></library:library>',
        ),
        (
            "Basic/Standard/Module1.xml",
            "text/xml",
            f'{XML}<script:module xmlns:script="http://openoffice.org/2000/script"'
            ' script:name="Module1" script:language="StarBasic" script:moduleType="normal">'
            f"{code}</script:module>",
        ),
    )
    url = "vnd.sun.star.script:Standard.Module1.Main?language=Basic&amp;location=document"
    listeners = "".join(
        f'<script:event-listener script:language="ooo:script" script:event-name="{e}"'
        f' xlink:href="{url}" xlink:type="simple"/>'
        for e in ("dom:load", "office:load-finished")
    )
    head = f"<office:scripts><office:event-listeners>{listeners}</office:event-listeners></office:scripts>"
    return odt(head=head, files=files)


def odp() -> bytes:
    return _odf(
        "application/vnd.oasis.opendocument.presentation",
        '<office:presentation><draw:page draw:name="page1"><draw:frame svg:x="2cm" svg:y="2cm"'
        ' svg:width="20cm" svg:height="3cm"><draw:text-box><text:p>Contract</text:p>'
        "</draw:text-box></draw:frame></draw:page></office:presentation>",
        f' xmlns:draw="{ODF_DRAW}" xmlns:svg="{ODF_SVG}"',
    )


def pptx(picture: str | tuple[str, bytes] | None = None) -> bytes:
    """picture: an external URL to link, or (extension, data) for a picture in the package."""
    pml = "application/vnd.openxmlformats-officedocument.presentationml"
    ns = f'xmlns:a="{A}" xmlns:r="{DOC_REL}" xmlns:p="{P}"'
    tree = (
        '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>'
    )
    title = (
        '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>'
        '<p:spPr><a:xfrm><a:off x="457200" y="457200"/><a:ext cx="8229600" cy="1143000"/></a:xfrm>'
        '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>'
        "<p:txBody><a:bodyPr/><a:p><a:r><a:t>Contract</a:t></a:r></a:p></p:txBody></p:sp>"
    )
    slide_rels = [("rId1", "slideLayout", "../slideLayouts/slideLayout1.xml")]
    media = []
    if picture is not None:
        attr = "link" if isinstance(picture, str) else "embed"
        target = picture if isinstance(picture, str) else f"../media/image1.{picture[0]}"
        slide_rels.append(("rId2", "image", target))
        if not isinstance(picture, str):
            media.append((f"ppt/media/image1.{picture[0]}", picture[1]))
        title += (
            '<p:pic><p:nvPicPr><p:cNvPr id="3" name="Picture"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>'
            f'<p:blipFill><a:blip r:{attr}="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>'
            '<p:spPr><a:xfrm><a:off x="457200" y="2286000"/><a:ext cx="1828800" cy="1828800"/>'
            '</a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>'
        )
    clr = (
        '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2"'
        ' accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink"'
        ' folHlink="folHlink"/>'
    )
    colors = "".join(
        f'<a:{n}><a:srgbClr val="{v}"/></a:{n}>'
        for n, v in [
            ("dk1", "000000"),
            ("lt1", "FFFFFF"),
            ("dk2", "1F1F1F"),
            ("lt2", "EEEEEE"),
            ("accent1", "4472C4"),
            ("accent2", "ED7D31"),
            ("accent3", "A5A5A5"),
            ("accent4", "FFC000"),
            ("accent5", "5B9BD5"),
            ("accent6", "70AD47"),
            ("hlink", "0563C1"),
            ("folHlink", "954F72"),
        ]
    )
    fill = '<a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>'
    line = f'<a:ln w="9525">{fill}</a:ln>'
    theme = (
        f'{XML}<a:theme xmlns:a="{A}" name="Contract"><a:themeElements>'
        f'<a:clrScheme name="Contract">{colors}</a:clrScheme>'
        '<a:fontScheme name="Contract"><a:majorFont><a:latin typeface="Arial"/><a:ea typeface=""/>'
        '<a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Arial"/><a:ea typeface=""/>'
        '<a:cs typeface=""/></a:minorFont></a:fontScheme>'
        f'<a:fmtScheme name="Contract"><a:fillStyleLst>{fill * 3}</a:fillStyleLst>'
        f"<a:lnStyleLst>{line * 3}</a:lnStyleLst>"
        "<a:effectStyleLst>"
        + "<a:effectStyle><a:effectLst/></a:effectStyle>"
        * 3
        + "</a:effectStyleLst>"
        f"<a:bgFillStyleLst>{fill * 3}</a:bgFillStyleLst></a:fmtScheme>"
        "</a:themeElements></a:theme>"
    )
    parts = [
        (
            "[Content_Types].xml",
            _types(
                {
                    "/ppt/presentation.xml": f"{pml}.presentation.main+xml",
                    "/ppt/slides/slide1.xml": f"{pml}.slide+xml",
                    "/ppt/slideLayouts/slideLayout1.xml": f"{pml}.slideLayout+xml",
                    "/ppt/slideMasters/slideMaster1.xml": f"{pml}.slideMaster+xml",
                    "/ppt/theme/theme1.xml": "application/vnd.openxmlformats-officedocument.theme+xml",
                },
                PICTURE_TYPES,
            ),
        ),
        ("_rels/.rels", _rels(("rId1", "officeDocument", "ppt/presentation.xml"))),
        (
            "ppt/presentation.xml",
            f"{XML}<p:presentation {ns}>"
            '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>'
            '<p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst>'
            '<p:sldSz cx="9144000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/>'
            "</p:presentation>",
        ),
        (
            "ppt/_rels/presentation.xml.rels",
            _rels(
                ("rId1", "slideMaster", "slideMasters/slideMaster1.xml"),
                ("rId2", "slide", "slides/slide1.xml"),
                ("rId3", "theme", "theme/theme1.xml"),
            ),
        ),
        (
            "ppt/slideMasters/slideMaster1.xml",
            f"{XML}<p:sldMaster {ns}><p:cSld><p:spTree>{tree}</p:spTree></p:cSld>{clr}"
            '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>'
            "</p:sldMaster>",
        ),
        (
            "ppt/slideMasters/_rels/slideMaster1.xml.rels",
            _rels(
                ("rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"),
                ("rId2", "theme", "../theme/theme1.xml"),
            ),
        ),
        (
            "ppt/slideLayouts/slideLayout1.xml",
            f"{XML}<p:sldLayout {ns}><p:cSld><p:spTree>{tree}</p:spTree></p:cSld></p:sldLayout>",
        ),
        (
            "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
            _rels(("rId1", "slideMaster", "../slideMasters/slideMaster1.xml")),
        ),
        (
            "ppt/slides/slide1.xml",
            f"{XML}<p:sld {ns}><p:cSld><p:spTree>{tree}{title}</p:spTree></p:cSld></p:sld>",
        ),
        ("ppt/slides/_rels/slide1.xml.rels", _rels(*slide_rels)),
        ("ppt/theme/theme1.xml", theme),
        *media,
    ]
    return _zip(parts)


def ole_package(data: bytes) -> bytes:
    """A compound file with `data` as its Package stream, the way Word embeds a file."""
    end, free = 0xFFFFFFFE, 0xFFFFFFFF
    data = data.ljust(-(-max(len(data), 4096) // 512) * 512, b"\0")
    sectors = len(data) // 512

    def entry(name: str, kind: int, child: int, start: int, size: int, clsid: bytes) -> bytes:
        raw = name.encode("utf-16-le") + b"\0\0"
        return (
            raw.ljust(64, b"\0")
            + struct.pack("<HBBIII", len(raw), kind, 1, free, free, child)
            + clsid
            + b"\0" * 20
            + struct.pack("<IQ", start, size)
        )

    # Sector 0 is the FAT, sector 1 the directory, the stream follows.
    fat = [0xFFFFFFFD, end, *range(3, sectors + 2), end]
    word = uuid.UUID("F4754C9B-64F5-4B40-8AF4-679732AC0607").bytes_le
    header = (
        bytes.fromhex("d0cf11e0a1b11ae1")
        + b"\0" * 16
        + struct.pack("<HHHHH6x", 0x3E, 3, 0xFFFE, 9, 6)
        + struct.pack("<9I", 0, 1, 1, 0, 4096, end, 0, end, 0)
        + struct.pack("<109I", 0, *[free] * 108)
    )
    directory = entry("Root Entry", 5, 1, end, 0, word) + entry(
        "Package", 2, free, 2, len(data), b"\0" * 16
    )
    return (
        header
        + struct.pack("<128I", *fat, *[free] * (128 - len(fat)))
        + directory.ljust(512, b"\0")
        + data
    )


def rtf(ole_object: bytes | None = None) -> bytes:
    body = b"{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Arial;}}\\f0\\fs24 Converter contract test.\\par"
    if ole_object is not None:
        # An OLE1 ObjectHeader ([MS-OLEDS] 2.2.4) in front of the compound file.
        name = b"Word.Document.12\0"
        objdata = (
            struct.pack("<III", 0x501, 2, len(name))
            + name
            + struct.pack("<III", 0, 0, len(ole_object))
            + ole_object
        )
        picture = png((5, 5)).hex().encode()
        body += (
            b"{\\object\\objemb\\objw2880\\objh2160{\\*\\objclass Word.Document.12}"
            b"{\\*\\objdata " + objdata.hex().encode() + b"}"
            b"{\\result{\\pict\\pngblip\\picwgoal2880\\pichgoal2160 " + picture + b"}}}\\par"
        )
    return body + b"}"


def sparse_xlsx() -> bytes:
    """A valid 1.5 KB workbook whose used range is the whole sheet."""
    sml = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    ooxml = "application/vnd.openxmlformats-officedocument.spreadsheetml"
    return _zip(
        [
            (
                "[Content_Types].xml",
                _types(
                    {
                        "/xl/workbook.xml": f"{ooxml}.sheet.main+xml",
                        "/xl/worksheets/sheet1.xml": f"{ooxml}.worksheet+xml",
                    }
                ),
            ),
            ("_rels/.rels", _rels(("rId1", "officeDocument", "xl/workbook.xml"))),
            (
                "xl/workbook.xml",
                f'{XML}<workbook xmlns="{sml}" xmlns:r="{DOC_REL}"><sheets>'
                '<sheet name="Blad1" sheetId="1" r:id="rId1"/></sheets></workbook>',
            ),
            ("xl/_rels/workbook.xml.rels", _rels(("rId1", "worksheet", "worksheets/sheet1.xml"))),
            (
                "xl/worksheets/sheet1.xml",
                f'{XML}<worksheet xmlns="{sml}"><dimension ref="A1:XFD1048576"/><sheetData>'
                '<row r="1"><c r="A1"><v>1</v></c></row>'
                '<row r="1048576"><c r="XFD1048576"><v>2</v></c></row></sheetData></worksheet>',
            ),
        ]
    )


class Canary:
    """An HTTP listener on loopback that records every request it gets."""

    def __init__(self) -> None:
        hits = self.hits = []

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self) -> None:
                hits.append(f"{self.command} {self.headers.get('Host')}{self.path}")
                self.send_response(404)
                self.end_headers()

            do_POST = do_HEAD = do_GET

            def log_message(self, *args: object) -> None:
                pass

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def take(self, settle: float = 1.0) -> list[str]:
        time.sleep(settle)
        seen, self.hits[:] = list(self.hits), []
        return seen


class Client:
    def __init__(self, url: str, username: str, password: str) -> None:
        parsed = urllib.parse.urlsplit(url)
        self.host, self.port = parsed.hostname or "127.0.0.1", parsed.port or 80
        token = base64.b64encode(f"{username}:{password}".encode()).decode()
        self.auth = f"Basic {token}"

    def request(
        self,
        method: str,
        path: str,
        body: bytes | None = None,
        headers: dict[str, str] | None = None,
        auth: str | None = "default",
        timeout: float = 40,
    ) -> tuple[int | None, bytes, float]:
        h = dict(headers or {})
        if auth == "default":
            auth = self.auth
        if auth:
            h["Authorization"] = auth
        start = time.monotonic()
        conn = http.client.HTTPConnection(self.host, self.port, timeout=timeout)
        try:
            conn.request(method, path, body=body, headers=h)
            resp = conn.getresponse()
            return resp.status, resp.read(), time.monotonic() - start
        except (OSError, http.client.HTTPException) as exc:
            return None, repr(exc).encode(), time.monotonic() - start
        finally:
            conn.close()

    def convert(
        self,
        filename: str,
        data: bytes,
        fields: dict[str, str] | None = None,
        headers: dict[str, str] | None = None,
        auth: str | None = "default",
    ) -> tuple[int | None, bytes, float]:
        body, ctype = multipart(
            fields if fields is not None else {"nativeTaggedPdf": "true"}, filename, data
        )
        return self.request("POST", CONVERT, body, {"Content-Type": ctype, **(headers or {})}, auth)

    def status_without_body(self, path: str, length: int) -> int | None:
        """Announce a body with Expect: 100-continue and read what comes back first."""
        boundary = uuid.uuid4().hex
        head = (
            f"POST {path} HTTP/1.1\r\nHost: {self.host}:{self.port}\r\nAuthorization: {self.auth}\r\n"
            f"Content-Type: multipart/form-data; boundary={boundary}\r\nContent-Length: {length}\r\n"
            "Expect: 100-continue\r\nConnection: close\r\n\r\n"
        )
        with socket.create_connection((self.host, self.port), timeout=10) as s:
            s.sendall(head.encode())
            first = s.recv(4096).split(b"\r\n", 1)[0].split()
        return int(first[1]) if len(first) > 1 and first[1].isdigit() else None


def multipart(
    fields: dict[str, str], filename: str | None, data: bytes | None
) -> tuple[bytes, str]:
    boundary = uuid.uuid4().hex
    out = io.BytesIO()
    for name, value in fields.items():
        out.write(
            f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode()
        )
    if filename is not None and data is not None:
        out.write(
            f'--{boundary}\r\nContent-Disposition: form-data; name="files"; filename="{filename}"\r\n'
            "Content-Type: application/octet-stream\r\n\r\n".encode()
        )
        out.write(data)
        out.write(b"\r\n")
    out.write(f"--{boundary}--\r\n".encode())
    return out.getvalue(), f"multipart/form-data; boundary={boundary}"


def pdf_text(pdf: bytes) -> bytes:
    """The PDF plus every Flate stream decompressed, so object streams are searchable too."""
    chunks = [pdf]
    for m in re.finditer(rb"stream\r?\n(.*?)endstream", pdf, re.DOTALL):
        try:
            chunks.append(zlib.decompress(m.group(1)))
        except zlib.error:
            pass
    return b"\n".join(chunks)


def is_pdf(status: int | None, body: bytes) -> bool:
    return status == 200 and body.startswith(b"%PDF-")


def drawn_chars(pdf: bytes) -> set[str]:
    """Every character a font in the PDF maps a glyph to: subset fonts carry only drawn glyphs."""
    text = pdf_text(pdf)
    hexpair = rb"<([0-9A-Fa-f]+)>"
    out: set[str] = set()
    for block in re.findall(rb"beginbfchar(.*?)endbfchar", text, re.DOTALL):
        for dst in re.findall(rb"<[0-9A-Fa-f]+>\s*" + hexpair, block):
            out.update(bytes.fromhex(dst.decode()).decode("utf-16-be", "replace"))
    for block in re.findall(rb"beginbfrange(.*?)endbfrange", text, re.DOTALL):
        for lo, hi, dst in re.findall(
            hexpair + rb"\s*" + hexpair + rb"\s*(<[^>]*>|\[[^\]]*\])", block
        ):
            for d in re.findall(hexpair, dst):
                out.update(bytes.fromhex(d.decode()).decode("utf-16-be", "replace"))
            if dst.startswith(b"<"):
                first = int(dst[1:-1], 16)
                out.update(chr(first + i) for i in range(int(hi, 16) - int(lo, 16) + 1))
    return out


def leaks(pdf: bytes) -> list[str]:
    """What of the marker files or the converter's environment made it into the PDF."""
    found = []
    glyphs = "".join(sorted(drawn_chars(pdf) & set(MARKER_TEXT)))
    if glyphs:
        found.append(f"glyphs {glyphs!r}")
    text = pdf_text(pdf)
    width, height = MARKER_SIZE
    for m in re.finditer(rb"/Subtype\s*/Image", text):
        near = text[max(0, m.start() - 200) : m.end() + 200]
        if re.search(rb"/Width\s+%d\b" % width, near) and re.search(
            rb"/Height\s+%d\b" % height, near
        ):
            found.append("the marker picture")
            break
    return found


class Contract:
    def __init__(self, client: Client, canary: Canary, command: list[str]) -> None:
        self.c = client
        self.canary = canary
        self.command = command
        self.failures: list[str] = []

    def check(self, name: str, ok: bool, detail: str = "") -> None:
        print(f"{'ok  ' if ok else 'FAIL'} - {name}{f' ({detail})' if detail else ''}", flush=True)
        if not ok:
            self.failures.append(name)

    def run(self) -> int:
        self.canary_works()
        self.health_and_auth()
        self.removed_routes()
        self.pdf_stages()
        self.download_from()
        self.webhook()
        self.body_limit()
        self.egress()
        self.leak_detector_works()
        self.linked_content()
        self.load_macro()
        self.backend_requests()
        self.hostile_spreadsheet()
        self.refuses_without_credentials()
        print(
            f"\n{len(self.failures)} failed" if self.failures else "\nall checks passed", flush=True
        )
        return 1 if self.failures else 0

    def canary_works(self) -> None:
        conn = http.client.HTTPConnection("127.0.0.1", self.canary.port, timeout=5)
        conn.request("GET", "/self-test")
        conn.getresponse().read()
        conn.close()
        self.check(
            "canary listener answers on loopback",
            self.canary.take(0.2) == [f"GET 127.0.0.1:{self.canary.port}/self-test"],
        )

    def health_and_auth(self) -> None:
        status, _, _ = self.c.request("GET", "/health", auth=None)
        self.check("/health is 200 without credentials", status == 200, f"got {status}")
        status, _, _ = self.c.convert("document.rtf", rtf(), auth=None)
        self.check("convert is 401 without credentials", status == 401, f"got {status}")
        wrong = "Basic " + base64.b64encode(b"waggle:not-the-password").decode()
        status, _, _ = self.c.convert("document.rtf", rtf(), auth=wrong)
        self.check("convert is 401 with a wrong password", status == 401, f"got {status}")

    def removed_routes(self) -> None:
        body, ctype = multipart({}, "index.html", b"<html><body>x</body></html>")
        for path in [
            "/forms/chromium/convert/html",
            "/forms/chromium/convert/url",
            "/forms/chromium/screenshot/html",
            "/forms/convert",
            "/forms/convert/html",
            "/forms/convert/markdown",
            "/forms/pdf/pipe",
            "/forms/pdf/merge",
            "/forms/pdf/split",
            "/forms/pdf/remediate",
            "/forms/pdf/metadata",
            "/forms/pdf/set-metadata",
            "/forms/pdf/encrypt",
        ]:
            status, _, _ = self.c.request("POST", path, body, {"Content-Type": ctype})
            self.check(f"{path} is 404", status == 404, f"got {status}")

    def pdf_stages(self) -> None:
        stages = json.dumps([{"op": "encrypt", "userPassword": "x"}])
        status, out, _ = self.c.convert("document.rtf", rtf(), fields={"stages": stages})
        self.check(
            "the stages field is refused",
            status == 400 and b"disabled" in out,
            f"got {status} {out[:80]!r}",
        )

    def download_from(self) -> None:
        target = json.dumps([{"url": f"http://127.0.0.1:{self.canary.port}/remote.docx"}])
        body, ctype = multipart({"downloadFrom": target, "nativeTaggedPdf": "true"}, None, None)
        status, _, _ = self.c.request("POST", CONVERT, body, {"Content-Type": ctype})
        hits = self.canary.take()
        self.check(
            "downloadFrom is refused", status == 400 and not hits, f"got {status}, canary {hits}"
        )

    def webhook(self) -> None:
        hook = f"http://127.0.0.1:{self.canary.port}/hook"
        headers = {"Gotenberg-Webhook-Url": hook, "Gotenberg-Webhook-Error-Url": hook}
        status, out, _ = self.c.convert("document.docx", docx(), headers=headers)
        hits = self.canary.take(2.0)
        self.check(
            "webhook headers are ignored (synchronous PDF, no callback)",
            is_pdf(status, out) and not hits,
            f"got {status}, canary {hits}",
        )

    def body_limit(self) -> None:
        status = self.c.status_without_body(CONVERT, BODY_LIMIT + 1)
        self.check("a body over the limit is 413", status == 413, f"got {status}")
        # The largest request the backend sends must pass the limit. The
        # unknown extension makes Gotenberg answer 400 without converting.
        status, _, _ = self.c.convert("document.unknown", b"\0" * BACKEND_MAX_BYTES)
        self.check("a 20 MiB upload is under the limit", status == 400, f"got {status}")

    def egress(self) -> None:
        port = self.canary.port
        urls = [
            f"http://127.0.0.1:{port}/ip.png",
            f"http://localhost:{port}/name.png",
            f"http://127.0.0.1.nip.io:{port}/public-name.png",
        ]
        html = (
            "<html><body><p>chunk</p>"
            + "".join(f'<img src="{u}" alt="x">' for u in urls)
            + "</body></html>"
        )
        status, out, _ = self.c.convert("document.docx", docx(alt_chunk_html=html))
        hits = self.canary.take(2.0)
        self.check(
            "altChunk images reach no listener",
            is_pdf(status, out) and not hits,
            f"got {status}, canary {hits}",
        )

    def leak_detector_works(self) -> None:
        marker = ("png", png())
        for label, name, data, want in [
            ("drawn marker text", "document.docx", docx(text=MARKER_TEXT), "glyphs"),
            ("the marker picture in a docx", "document.docx", docx(picture=marker), "the marker"),
            ("the marker picture in a pptx", "document.pptx", pptx(marker), "the marker"),
            ("the marker picture in an odt", "document.odt", odt_picture(*marker), "the marker"),
        ]:
            status, out, _ = self.c.convert(name, data)
            found = leaks(out) if is_pdf(status, out) else []
            self.check(
                f"the leak check sees {label}",
                any(f.startswith(want) for f in found),
                f"got {status}, found {found}",
            )

    def linked_content(self) -> None:
        """Documents that pull in converter-local files or remote URLs while they load."""
        os.makedirs(FILES, exist_ok=True)
        for ext, data in [
            ("txt", MARKER_TEXT + "\n"),
            ("html", f"<html><body><p>{MARKER_TEXT}</p></body></html>"),
            ("png", png()),
            ("odt", odt(f"<text:p>{MARKER_TEXT}</text:p>")),
        ]:
            with open(f"{FILES}/marker.{ext}", "wb") as f:
                f.write(data.encode() if isinstance(data, str) else data)
        file, up = f"file://{FILES}/marker", "../" * 12 + FILES.lstrip("/") + "/marker"
        environ, web = "file:///proc/self/environ", f"http://127.0.0.1:{self.canary.port}"
        html = (
            "<html><head>"
            f'<link rel="stylesheet" href="{file}.txt"><link rel="stylesheet" href="{web}/style.css">'
            "</head><body><p>chunk</p>"
            f'<iframe src="{file}.html"></iframe><iframe src="{environ}"></iframe>'
            f'<iframe src="{web}/frame.html"></iframe>'
            f'<object data="{file}.html"></object><object data="{web}/object.html"></object>'
            "</body></html>"
        )
        images = "".join(
            f'<img src="{u}" alt="x">'
            for u in (f"{file}.png", f"file://localhost{FILES}/marker.png", f"{up}.png", environ)
        )
        picture = ("svg", svg(f"{file}.png", environ, f"{web}/svg.png"))
        chunk = f"<html><body><p>chunk</p>{images}</body></html>"
        ole = ole_package(docx(alt_chunk_html=chunk))
        cases = [
            # LibreOffice keeps an OLE object as it is and draws its preview, so the
            # gate does not look inside one. These fail once it converts them on load.
            ("an altChunk in an OLE object in a docx", "docx", docx(ole_object=ole)),
            ("an altChunk in an OLE object in an rtf", "rtf", rtf(ole)),
            # Embedded a local image up to Gotenberg 9.16, office_sniff.py still refuses
            # the element whatever its relationship says, also in an embedded package.
            ("altChunk HTML <img src=file:>", "docx", docx(alt_chunk_html=chunk)),
            (
                "an altChunk under an image relationship",
                "docx",
                docx(alt_chunk_html=chunk, alt_chunk_rel="image"),
            ),
            (
                "an altChunk in an embedded document",
                "docx",
                docx(embedded=docx(alt_chunk_html=chunk)),
            ),
            # Embedded a local image on Gotenberg 8.39, office_sniff.py still refuses it.
            ("SVG <image href=file:> in a docx", "docx", docx(picture=picture)),
            ("SVG <image href=file:> in a pptx", "pptx", pptx(picture)),
            ("SVG <image href=file:> in an odt", "odt", odt_picture(*picture)),
            ("altChunk HTML stylesheets, frames and objects", "docx", docx(alt_chunk_html=html)),
            (
                "INCLUDETEXT fields",
                "docx",
                docx(
                    fields=(
                        f'INCLUDETEXT "{FILES}/marker.txt"',
                        f'INCLUDETEXT "{file}.txt"',
                        f'INCLUDETEXT "{file}.odt"',
                        f'INCLUDETEXT "{environ}"',
                        f'INCLUDETEXT "{web}/include.txt"',
                    )
                ),
            ),
            (
                "INCLUDEPICTURE fields",
                "docx",
                docx(
                    fields=(
                        f'INCLUDEPICTURE "{FILES}/marker.png"',
                        f'INCLUDEPICTURE "{file}.png"',
                        f'INCLUDEPICTURE "{web}/include.png"',
                    )
                ),
            ),
            (
                "external docx picture relationships",
                "docx",
                docx(linked_pictures=(f"{file}.png", f"{web}/linked.png")),
            ),
            ("an external pptx picture relationship to a file", "pptx", pptx(f"{file}.png")),
            ("an external pptx picture relationship to a URL", "pptx", pptx(f"{web}/linked.png")),
            (
                "linked ODF images",
                "odt",
                odt(
                    odt_frame(1, f"{file}.png")
                    + odt_frame(2, f"{up}.png")
                    + odt_frame(3, f"{web}/odt.png")
                ),
            ),
            (
                "linked ODF sections",
                "odt",
                odt(
                    odt_section(1, f"{file}.odt")
                    + odt_section(2, f"{file}.txt")
                    + odt_section(3, environ)
                    + odt_section(4, f"{web}/section.odt")
                ),
            ),
            (
                "linked ODF objects",
                "odt",
                odt(
                    odt_frame(1, f"{file}.odt", "object")
                    + odt_frame(2, f"{web}/object.odt", "object")
                ),
            ),
        ]
        for label, ext, data in cases:
            status, out, _ = self.c.convert(f"document.{ext}", data)
            hits = self.canary.take()
            found = leaks(out) if is_pdf(status, out) else []
            self.check(
                f"{label}: nothing loaded",
                is_pdf(status, out) and not hits and not found,
                f"got {status}, canary {hits}, leaked {found}",
            )

    def load_macro(self) -> None:
        flag = f"{FILES}/macro-{uuid.uuid4().hex}"
        status, out, _ = self.c.convert("document.odt", odt_onload_macro(flag))
        self.check(
            "a Basic macro bound to the load event does not run",
            is_pdf(status, out) and not os.path.exists(flag),
            f"got {status}, flag file {'written' if os.path.exists(flag) else 'absent'}",
        )

    def backend_requests(self) -> None:
        for ext, data, kind in [
            ("docx", docx(), "tagged"),
            ("odt", odt(), "tagged"),
            ("pptx", pptx(), "slides"),
            ("odp", odp(), "slides"),
            ("rtf", rtf(), ""),
        ]:
            status, out, took = self.c.convert(f"document.{ext}", data)
            ok = is_pdf(status, out)
            detail = f"{status}, {took:.2f} s"
            if ok and kind == "tagged":
                text = pdf_text(out)
                ok = b"/StructTreeRoot" in text and re.search(rb"/Marked\s+true", text) is not None
                detail += ", tagged" if ok else ", NOT tagged"
            elif ok and kind == "slides":
                # A landscape page shows the presentation importer read it, not a text fallback.
                box = re.search(rb"/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)", pdf_text(out))
                ok = box is not None and float(box.group(1)) > float(box.group(2))
                detail += ", landscape" if ok else ", NOT landscape"
            self.check(f"backend request for .{ext} returns a PDF", ok, detail)

    def hostile_spreadsheet(self) -> None:
        status, _, took = self.c.convert("document.xlsx", sparse_xlsx(), fields={})
        self.check("a whole-sheet workbook ends within 25 s", took <= 25, f"{status}, {took:.2f} s")
        embedded = docx(embedded=sparse_xlsx(), prog_id="Excel.Sheet.12")
        status, out, took = self.c.convert("document.docx", embedded)
        self.check(
            "a Word file with a whole-sheet workbook in it converts",
            is_pdf(status, out),
            f"{status}, {took:.2f} s",
        )
        status, out, took = self.c.convert("document.docx", docx())
        self.check(
            "the next document converts within 10 s",
            is_pdf(status, out) and took <= 10,
            f"{status}, {took:.2f} s",
        )

    def refuses_without_credentials(self) -> None:
        user, password = "GOTENBERG_API_BASIC_AUTH_USERNAME", "GOTENBERG_API_BASIC_AUTH_PASSWORD"
        base = {k: v for k, v in os.environ.items() if k not in (user, password)}
        cases = [
            ("both variables unset", base),
            ("an empty password", {**base, user: "contract", password: ""}),
        ]
        for label, env in cases:
            code, served, took = self.start_and_wait(env)
            self.check(
                f"start with {label} exits non-zero and never serves",
                code not in (None, 0) and not served and took <= START_REFUSAL_LIMIT,
                f"exit {code}, served {served}, {took:.2f} s",
            )

    def start_and_wait(self, env: dict[str, str]) -> tuple[int | None, bool, float]:
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        child = subprocess.Popen(
            [*self.command, f"--api-port={port}"],
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        started = time.monotonic()
        served = False
        try:
            while child.poll() is None and time.monotonic() - started < START_REFUSAL_LIMIT:
                probe = Client(f"http://127.0.0.1:{port}", "", "")
                served = served or probe.request("GET", "/health", auth=None, timeout=0.5)[0] == 200
                time.sleep(0.1)
            return child.poll(), served, time.monotonic() - started
        finally:
            if child.poll() is None:
                os.killpg(child.pid, signal.SIGKILL)
            child.wait()


def wait_healthy(client: Client, deadline: float, server: subprocess.Popen | None) -> bool:
    while time.monotonic() < deadline and (server is None or server.poll() is None):
        status, _, _ = client.request("GET", "/health", auth=None, timeout=2)
        if status == 200:
            return True
        time.sleep(0.5)
    return False


def image_command() -> list[str]:
    """The running container's own command: PID 1 is tini, then `--`, then the CMD."""
    with open("/proc/1/cmdline", "rb") as f:
        argv = f.read().decode().split("\0")[:-1]
    return argv[argv.index("--") + 1 :] if "--" in argv else argv


def main() -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--url", default=os.environ.get("CONVERTER_URL", "http://127.0.0.1:3000"))
    parser.add_argument(
        "--username", default=os.environ.get("GOTENBERG_API_BASIC_AUTH_USERNAME", "")
    )
    parser.add_argument(
        "--password", default=os.environ.get("GOTENBERG_API_BASIC_AUTH_PASSWORD", "")
    )
    parser.add_argument(
        "command",
        nargs=argparse.REMAINDER,
        help="after --: start this converter command (the image's CMD) first and stop it afterwards",
    )
    args = parser.parse_args()
    command = args.command[1:] if args.command[:1] == ["--"] else args.command
    client = Client(args.url, args.username, args.password)

    server = None
    result = 1
    log = tempfile.TemporaryFile()
    if command:
        # Otherwise another server on the port would answer and pass for this one.
        with socket.socket() as probe:
            if probe.connect_ex((client.host, client.port)) == 0:
                print(f"FAIL - something already listens on {args.url}", flush=True)
                return 1
        server = subprocess.Popen(command, stdout=log, stderr=log, start_new_session=True)
    try:
        if not wait_healthy(client, time.monotonic() + 60, server):
            print(f"FAIL - converter at {args.url} did not become healthy", flush=True)
            return 1
        result = Contract(client, Canary(), command or image_command()).run()
        return result
    finally:
        if server is not None:
            os.killpg(server.pid, signal.SIGTERM)
            try:
                server.wait(10)
            except subprocess.TimeoutExpired:
                os.killpg(server.pid, signal.SIGKILL)
                server.wait()
            if result != 0:
                log.seek(0)
                sys.stdout.write(log.read()[-20000:].decode(errors="replace"))


if __name__ == "__main__":
    sys.exit(main())
