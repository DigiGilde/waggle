"""Deterministic example attachments for the fake Mattermost server.

Dev-only tooling - lives outside the `waggle` package, never shipped. Given a
file id, it synthesises a self-contained example file so a connected fake-mm
(or the dev seed) can show working attachments in a local preview without a
real Mattermost. Type is chosen by id prefix:

    devimg*  -> PNG image   (two colour bands, colour derived from the id)
    devpdf*  -> single-page PDF
    devhtml* -> self-contained HTML report (inline CSS + inline-SVG chart)
    devmd*   -> markdown document, for the text preview's rendered view
    devyaml* -> YAML config, for the highlighted source view
    devlog*  -> plain-text log
    devdocx* / devodt* / devrtf* / devpptx* / devodp* -> minimal Word, ODF
                text, RTF, PowerPoint and ODF presentation files, for the
                document preview (needs the converter)
    devxlsx* -> minimal Excel workbook: no preview, the card downloads

The three text kinds pad themselves to roughly N kilobytes when the id ends in
`k<N>` (`devmdk400`), so a preview can be checked against a file that scrolls -
and against one over the frontend's 1 MB cap, which must fall back to a
download. The suffix stays alphanumeric because the file proxy rejects any id
that is not (`file_id.isalnum()`).

Content is a pure function of the id, so the same card always renders the same
file. No third-party dependencies: the PNG and PDF are assembled by hand.
"""

from __future__ import annotations

import hashlib
import io
import re
import struct
import zipfile
import zlib
from collections.abc import Callable


def _digest(seed: str) -> bytes:
    return hashlib.sha256(seed.encode("utf-8")).digest()


def _png_chunk(tag: bytes, data: bytes) -> bytes:
    body = tag + data
    return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)


def png_bytes(seed: str, width: int = 480, height: int = 270) -> bytes:
    """A valid RGB PNG with two horizontal colour bands from the id hash."""
    h = _digest(seed)
    top = bytes((h[0], h[1], h[2]))
    bottom = bytes((h[3], h[4], h[5]))
    rows = [(top if y < height // 2 else bottom) * width for y in range(height)]
    raw = b"".join(b"\x00" + row for row in rows)
    sig = b"\x89PNG\r\n\x1a\n"
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (
        sig
        + _png_chunk(b"IHDR", ihdr)
        + _png_chunk(b"IDAT", zlib.compress(raw, 9))
        + _png_chunk(b"IEND", b"")
    )


def pdf_bytes(seed: str) -> bytes:
    """A minimal single-page PDF with a title line, valid xref table."""
    title = f"Voorbeeld-PDF ({seed})".replace("(", r"\(").replace(")", r"\)")
    content = (
        f"BT /F1 20 Tf 40 130 Td ({title}) Tj "
        "0 -40 Td /F1 12 Tf (Gegenereerd door fake-mm voor lokale preview.) Tj ET"
    ).encode("latin-1", "replace")
    objects = [
        b"<</Type/Catalog/Pages 2 0 R>>",
        b"<</Type/Pages/Kids[3 0 R]/Count 1>>",
        (
            b"<</Type/Page/Parent 2 0 R/MediaBox[0 0 480 200]"
            b"/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>"
        ),
        b"<</Length %d>>stream\n" % len(content) + content + b"\nendstream",
        b"<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
    ]
    out = b"%PDF-1.4\n"
    offsets: list[int] = []
    for i, obj in enumerate(objects, start=1):
        offsets.append(len(out))
        out += b"%d 0 obj" % i + obj + b"endobj\n"
    xref_pos = len(out)
    count = len(objects) + 1
    out += b"xref\n0 %d\n0000000000 65535 f \n" % count
    for off in offsets:
        out += b"%010d 00000 n \n" % off
    out += b"trailer<</Size %d/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF" % (count, xref_pos)
    return out


def html_bytes(seed: str) -> bytes:
    """A self-contained HTML report - the showcase for the sandboxed preview."""
    h = _digest(seed)
    labels = ["Aanvragen", "Toegekend", "Afgewezen", "In behandeling", "Ingetrokken"]
    values = [10 + h[i] % 90 for i in range(len(labels))]
    peak = max(values)
    bars = []
    for i, (label, value) in enumerate(zip(labels, values, strict=True)):
        bar_h = round(value / peak * 160)
        x = 40 + i * 90
        bars.append(
            f'<rect x="{x}" y="{200 - bar_h}" width="54" height="{bar_h}" rx="4" fill="#185fa5"/>'
            f'<text x="{x + 27}" y="{195 - bar_h}" text-anchor="middle" '
            f'font-size="13" fill="#1f1f1d">{value}</text>'
            f'<text x="{x + 27}" y="222" text-anchor="middle" font-size="12" '
            f'fill="#5f5e5a">{label}</text>'
        )
    svg = (
        '<svg viewBox="0 0 500 240" role="img" aria-label="Staafdiagram" '
        'style="max-width:100%;height:auto">' + "".join(bars) + "</svg>"
    )
    doc = f"""<!DOCTYPE html>
<html lang="nl">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Voorbeeldrapport {seed}</title>
<style>
  :root {{ color-scheme: light dark; }}
  body {{ font-family: system-ui, sans-serif; margin: 0; padding: 2.5rem;
          line-height: 1.6; color: #1f1f1d; background: #ffffff; }}
  h1 {{ font-size: 1.6rem; margin: 0 0 .25rem; }}
  .lead {{ color: #5f5e5a; margin: 0 0 2rem; }}
  section {{ border: 1px solid #dcdad2; border-radius: 8px; padding: 1.5rem;
             margin-bottom: 1.5rem; }}
  h2 {{ font-size: 1.1rem; margin: 0 0 .75rem; }}
  @media (prefers-color-scheme: dark) {{
    body {{ color: #ececea; background: #1c1c1a; }}
    .lead {{ color: #c2c0b6; }}
    section {{ border-color: #3a3a36; }}
  }}
</style>
</head>
<body>
  <h1>Voorbeeldrapport</h1>
  <p class="lead">Zelfstandig HTML-bestand, gegenereerd door fake-mm (id: {seed}).</p>
  <section>
    <h2>Aantallen per status</h2>
    {svg}
  </section>
  <section>
    <h2>Toelichting</h2>
    <p>Dit rapport draait in een afgeschermde sandbox-preview: scripts en
    grafieken werken, maar het bestand kan niet bij je Waggle-sessie, cookies
    of het netwerk. Precies het gedrag dat de HTML-bijlage-preview aantoont.</p>
  </section>
</body>
</html>"""
    return doc.encode("utf-8")


_KB_SUFFIX = re.compile(r"k(\d+)$")


def _target_bytes(seed: str) -> int:
    """The `k<N>` suffix as a byte count, or 0 when the id carries none."""
    m = _KB_SUFFIX.search(seed)
    return int(m.group(1)) * 1024 if m else 0


def _pad_to(text: str, seed: str, filler: Callable[[int], str]) -> str:
    """Grow `text` with generated filler until it reaches the id's target size."""
    target = _target_bytes(seed)
    if target <= len(text.encode("utf-8")):
        return text
    out = [text]
    size = len(text.encode("utf-8"))
    block = 0
    while size < target:
        chunk = filler(block)
        out.append(chunk)
        size += len(chunk.encode("utf-8"))
        block += 1
    return "".join(out)


def markdown_bytes(seed: str) -> bytes:
    """A markdown document covering the constructs the rendered view must show."""
    h = _digest(seed)
    doc = f"""# Notulen wekelijks overleg

_Voorbeeldbijlage van fake-mm (id: {seed})._

Aanwezig: **Sam**, **Noor** en een `bot`. Dit bestand bestaat om de
tekst-voorvertoning te bekijken: koppen, lijsten, een tabel, een codeblok en een
[link naar de repo](https://github.com/DigiGilde/waggle).

## Besluiten

1. De voorvertoning rendert markdown standaard.
2. De broncode blijft een klik weg.
3. Grote bestanden vallen terug op downloaden.

- [x] Afgerond punt
- [ ] Open punt

## Cijfers

| Status | Aantal |
| --- | --- |
| Aanvragen | {10 + h[0] % 90} |
| Toegekend | {10 + h[1] % 90} |
| Afgewezen | {10 + h[2] % 90} |

## Codeblok

```python
def kind(attachment):
    return "markdown" if attachment.name.endswith(".md") else "text"
```

> Een blockquote, om de laatste marge te zien.
"""

    def filler(block: int) -> str:
        return (
            f"\n## Paragraaf {block + 1}\n\n"
            "Opvultekst zodat het bestand groot genoeg is om te scrollen. "
            "Dezelfde regel herhaalt zich, want de inhoud doet hier niet mee - "
            "alleen de lengte.\n"
        )

    return _pad_to(doc, seed, filler).encode("utf-8")


def yaml_bytes(seed: str) -> bytes:
    """A YAML config, for the syntax-highlighted source view."""
    doc = f"""# Voorbeeldconfiguratie van fake-mm (id: {seed})
service:
  name: waggle
  replicas: 2
  ports:
    - 8000
    - 8090
  features:
    text_preview: true
    html_preview: true
"""

    def filler(block: int) -> str:
        return f"extra_{block}:\n  key: waarde-{block}\n  enabled: {str(block % 2 == 0).lower()}\n"

    return _pad_to(doc, seed, filler).encode("utf-8")


def log_bytes(seed: str) -> bytes:
    """A plain-text log: no grammar, so the source view renders unhighlighted."""
    doc = f"2026-08-17 09:00:00 INFO  start voorbeeldlog (id: {seed})\n"

    def filler(block: int) -> str:
        level = ("INFO", "WARN", "ERROR")[block % 3]
        return f"2026-08-17 09:{block % 60:02d}:00 {level:5s} regel {block} van het voorbeeldlog\n"

    return _pad_to(doc, seed, filler).encode("utf-8")


def declared_size(file_id: str) -> int:
    """Byte count for the file's Mattermost metadata.

    Read from the `k<N>` suffix where there is one, so a 2 MB fixture does not
    have to be generated just to describe it - the frontend decides on this
    number whether a text attachment previews at all.
    """
    target = _target_bytes(file_id)
    if target:
        return target
    fixture = fixture_for(file_id)
    return len(fixture[0]) if fixture else 0


def _zip(entries: dict[str, str], *, stored_first: str | None = None) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        if stored_first:
            # ODF requires `mimetype` first and uncompressed.
            zf.writestr(stored_first, entries.pop(stored_first), zipfile.ZIP_STORED)
        for name, text in entries.items():
            zf.writestr(name, text)
    return buf.getvalue()


def _paragraphs(seed: str) -> list[str]:
    return [f"Alinea {i + 1} van {seed}: voorbeeldtekst voor de documentpreview." for i in range(8)]


def docx_bytes(seed: str) -> bytes:
    w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    body = f'<w:p><w:r><w:rPr><w:b/><w:sz w:val="36"/></w:rPr><w:t>Notitie {seed}</w:t></w:r></w:p>'
    body += "".join(f"<w:p><w:r><w:t>{p}</w:t></w:r></w:p>" for p in _paragraphs(seed))
    return _zip(
        {
            "[Content_Types].xml": (
                '<?xml version="1.0" encoding="UTF-8"?>'
                '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                '<Default Extension="rels" '
                'ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                '<Default Extension="xml" ContentType="application/xml"/>'
                '<Override PartName="/word/document.xml" ContentType="application/'
                'vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
                "</Types>"
            ),
            "_rels/.rels": (
                '<?xml version="1.0" encoding="UTF-8"?>'
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/'
                '2006/relationships/officeDocument" Target="word/document.xml"/>'
                "</Relationships>"
            ),
            "word/document.xml": (
                f'<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="{w}">'
                f"<w:body>{body}</w:body></w:document>"
            ),
        }
    )


def odt_bytes(seed: str) -> bytes:
    odf = "urn:oasis:names:tc:opendocument:xmlns"
    mime = "application/vnd.oasis.opendocument.text"
    paras = "".join(f"<text:p>{p}</text:p>" for p in _paragraphs(seed))
    return _zip(
        {
            "mimetype": mime,
            "META-INF/manifest.xml": (
                '<?xml version="1.0" encoding="UTF-8"?>'
                f'<manifest:manifest xmlns:manifest="{odf}:manifest:1.0" manifest:version="1.2">'
                f'<manifest:file-entry manifest:full-path="/" manifest:media-type="{mime}"/>'
                '<manifest:file-entry manifest:full-path="content.xml"'
                ' manifest:media-type="text/xml"/>'
                "</manifest:manifest>"
            ),
            "content.xml": (
                '<?xml version="1.0" encoding="UTF-8"?>'
                f'<office:document-content xmlns:office="{odf}:office:1.0"'
                f' xmlns:text="{odf}:text:1.0" office:version="1.2">'
                f'<office:body><office:text><text:h text:outline-level="1">Brief {seed}</text:h>'
                f"{paras}</office:text></office:body></office:document-content>"
            ),
        },
        stored_first="mimetype",
    )


def xlsx_bytes(seed: str) -> bytes:
    ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    h = _digest(seed)
    rows = [
        '<row r="1">'
        + "".join(f'<c t="inlineStr"><is><t>Kolom {c + 1}</t></is></c>' for c in range(12))
        + "</row>"
    ]
    for r in range(30):
        cells = "".join(f"<c><v>{(h[(r + c) % 32] * (c + 1)) % 1000}</v></c>" for c in range(12))
        rows.append(f'<row r="{r + 2}">{cells}</row>')
    return _zip(
        {
            "[Content_Types].xml": (
                '<?xml version="1.0" encoding="UTF-8"?>'
                '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                '<Default Extension="rels" '
                'ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                '<Default Extension="xml" ContentType="application/xml"/>'
                '<Override PartName="/xl/workbook.xml" ContentType="application/'
                'vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
                '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/'
                'vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
                "</Types>"
            ),
            "_rels/.rels": (
                '<?xml version="1.0" encoding="UTF-8"?>'
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                f'<Relationship Id="rId1" Type="{rel}/officeDocument" Target="xl/workbook.xml"/>'
                "</Relationships>"
            ),
            "xl/workbook.xml": (
                f'<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="{ns}" xmlns:r="{rel}">'
                '<sheets><sheet name="Begroting" sheetId="1" r:id="rId1"/></sheets></workbook>'
            ),
            "xl/_rels/workbook.xml.rels": (
                '<?xml version="1.0" encoding="UTF-8"?>'
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                f'<Relationship Id="rId1" Type="{rel}/worksheet" Target="worksheets/sheet1.xml"/>'
                "</Relationships>"
            ),
            "xl/worksheets/sheet1.xml": (
                f'<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="{ns}">'
                f"<sheetData>{''.join(rows)}</sheetData></worksheet>"
            ),
        }
    )


_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
_PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships"
_PML = "http://schemas.openxmlformats.org/presentationml/2006/main"
_DML = "http://schemas.openxmlformats.org/drawingml/2006/main"
_PML_CT = "application/vnd.openxmlformats-officedocument.presentationml"


def _rels(*rels: tuple[str, str]) -> str:
    items = "".join(
        f'<Relationship Id="rId{i}" Type="{_REL}/{kind}" Target="{target}"/>'
        for i, (kind, target) in enumerate(rels, start=1)
    )
    return (
        f'<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="{_PKG_REL}">'
        f"{items}</Relationships>"
    )


def _pml(root: str, body: str) -> str:
    return (
        f'<?xml version="1.0" encoding="UTF-8"?><p:{root} xmlns:p="{_PML}" xmlns:a="{_DML}"'
        f' xmlns:r="{_REL}">{body}</p:{root}>'
    )


def _shape(shape_id: int, placeholder: str, paragraphs: list[str]) -> str:
    paras = "".join(f"<a:p><a:r><a:t>{p}</a:t></a:r></a:p>" for p in paragraphs)
    return (
        f'<p:sp><p:nvSpPr><p:cNvPr id="{shape_id}" name="{placeholder}"/><p:cNvSpPr/>'
        f'<p:nvPr><p:ph type="{placeholder}"/></p:nvPr></p:nvSpPr><p:spPr/>'
        f"<p:txBody><a:bodyPr/>{paras}</p:txBody></p:sp>"
    )


def _sp_tree(shapes: str = "") -> str:
    return (
        '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/>'
        f"</p:nvGrpSpPr><p:grpSpPr/>{shapes}</p:spTree></p:cSld>"
    )


def _theme() -> str:
    colors = "".join(
        f'<a:{name}><a:srgbClr val="{value}"/></a:{name}>'
        for name, value in (
            ("dk1", "000000"),
            ("lt1", "FFFFFF"),
            ("dk2", "1F497D"),
            ("lt2", "EEECE1"),
            ("accent1", "4F81BD"),
            ("accent2", "C0504D"),
            ("accent3", "9BBB59"),
            ("accent4", "8064A2"),
            ("accent5", "4BACC6"),
            ("accent6", "F79646"),
            ("hlink", "0000FF"),
            ("folHlink", "800080"),
        )
    )
    font = '<a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/>'
    fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'
    line = f'<a:ln w="9525">{fill}</a:ln>'
    return (
        f'<?xml version="1.0" encoding="UTF-8"?><a:theme xmlns:a="{_DML}" name="Waggle">'
        f'<a:themeElements><a:clrScheme name="Waggle">{colors}</a:clrScheme>'
        f'<a:fontScheme name="Waggle"><a:majorFont>{font}</a:majorFont>'
        f"<a:minorFont>{font}</a:minorFont></a:fontScheme>"
        f'<a:fmtScheme name="Waggle"><a:fillStyleLst>{fill * 3}</a:fillStyleLst>'
        f"<a:lnStyleLst>{line * 3}</a:lnStyleLst>"
        f"<a:effectStyleLst>{'<a:effectStyle><a:effectLst/></a:effectStyle>' * 3}"
        f"</a:effectStyleLst><a:bgFillStyleLst>{fill * 3}</a:bgFillStyleLst>"
        "</a:fmtScheme></a:themeElements></a:theme>"
    )


def pptx_bytes(seed: str) -> bytes:
    slides = {
        f"ppt/slides/slide{n}.xml": _pml(
            "sld",
            _sp_tree(
                _shape(2, "title", [f"Dia {n} van {seed}"])
                + _shape(3, "body", _paragraphs(seed)[:4])
            ),
        )
        for n in (1, 2)
    }
    slide_rels = {
        f"ppt/slides/_rels/slide{n}.xml.rels": _rels(
            ("slideLayout", "../slideLayouts/slideLayout1.xml")
        )
        for n in (1, 2)
    }
    overrides = [
        ("/ppt/presentation.xml", "presentation.main+xml"),
        ("/ppt/slideMasters/slideMaster1.xml", "slideMaster+xml"),
        ("/ppt/slideLayouts/slideLayout1.xml", "slideLayout+xml"),
        ("/ppt/slides/slide1.xml", "slide+xml"),
        ("/ppt/slides/slide2.xml", "slide+xml"),
    ]
    content_types = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" '
        'ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        + "".join(
            f'<Override PartName="{part}" ContentType="{_PML_CT}.{kind}"/>'
            for part, kind in overrides
        )
        + '<Override PartName="/ppt/theme/theme1.xml" '
        'ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>'
        "</Types>"
    )
    master_body = (
        _sp_tree()
        + '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2"'
        ' accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6"'
        ' hlink="hlink" folHlink="folHlink"/>'
        '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>'
    )
    return _zip(
        {
            "[Content_Types].xml": content_types,
            "_rels/.rels": _rels(("officeDocument", "ppt/presentation.xml")),
            "ppt/presentation.xml": _pml(
                "presentation",
                '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>'
                '<p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/>'
                '</p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/><p:notesSz cx="6858000"'
                ' cy="9144000"/>',
            ),
            "ppt/_rels/presentation.xml.rels": _rels(
                ("slideMaster", "slideMasters/slideMaster1.xml"),
                ("slide", "slides/slide1.xml"),
                ("slide", "slides/slide2.xml"),
                ("theme", "theme/theme1.xml"),
            ),
            "ppt/slideMasters/slideMaster1.xml": _pml("sldMaster", master_body),
            "ppt/slideMasters/_rels/slideMaster1.xml.rels": _rels(
                ("slideLayout", "../slideLayouts/slideLayout1.xml"),
                ("theme", "../theme/theme1.xml"),
            ),
            "ppt/slideLayouts/slideLayout1.xml": _pml("sldLayout", _sp_tree()),
            "ppt/slideLayouts/_rels/slideLayout1.xml.rels": _rels(
                ("slideMaster", "../slideMasters/slideMaster1.xml")
            ),
            "ppt/theme/theme1.xml": _theme(),
            **slides,
            **slide_rels,
        }
    )


def odp_bytes(seed: str) -> bytes:
    odf = "urn:oasis:names:tc:opendocument:xmlns"
    mime = "application/vnd.oasis.opendocument.presentation"
    pages = "".join(
        f'<draw:page draw:name="Dia {n}" draw:master-page-name="Standaard">'
        '<draw:frame presentation:class="title" svg:x="1cm" svg:y="1cm" svg:width="24cm"'
        f' svg:height="3cm"><draw:text-box><text:p>Dia {n} van {seed}</text:p>'
        "</draw:text-box></draw:frame>"
        '<draw:frame presentation:class="outline" svg:x="1cm" svg:y="5cm" svg:width="24cm"'
        ' svg:height="12cm"><draw:text-box>'
        + "".join(f"<text:p>{p}</text:p>" for p in _paragraphs(seed)[:4])
        + "</draw:text-box></draw:frame></draw:page>"
        for n in (1, 2)
    )
    ns = (
        f'xmlns:office="{odf}:office:1.0" xmlns:style="{odf}:style:1.0"'
        f' xmlns:text="{odf}:text:1.0" xmlns:draw="{odf}:drawing:1.0"'
        f' xmlns:presentation="{odf}:presentation:1.0"'
        f' xmlns:svg="{odf}:svg-compatible:1.0" xmlns:fo="{odf}:xsl-fo-compatible:1.0"'
    )
    return _zip(
        {
            "mimetype": mime,
            "META-INF/manifest.xml": (
                '<?xml version="1.0" encoding="UTF-8"?>'
                f'<manifest:manifest xmlns:manifest="{odf}:manifest:1.0" manifest:version="1.2">'
                f'<manifest:file-entry manifest:full-path="/" manifest:media-type="{mime}"/>'
                '<manifest:file-entry manifest:full-path="content.xml"'
                ' manifest:media-type="text/xml"/>'
                '<manifest:file-entry manifest:full-path="styles.xml"'
                ' manifest:media-type="text/xml"/>'
                "</manifest:manifest>"
            ),
            "styles.xml": (
                f'<?xml version="1.0" encoding="UTF-8"?><office:document-styles {ns}'
                ' office:version="1.2"><office:automatic-styles>'
                '<style:page-layout style:name="PM1"><style:page-layout-properties'
                ' fo:page-width="28cm" fo:page-height="21cm"/></style:page-layout>'
                "</office:automatic-styles><office:master-styles>"
                '<style:master-page style:name="Standaard" style:page-layout-name="PM1"/>'
                "</office:master-styles></office:document-styles>"
            ),
            "content.xml": (
                f'<?xml version="1.0" encoding="UTF-8"?><office:document-content {ns}'
                ' office:version="1.2"><office:body><office:presentation>'
                f"{pages}</office:presentation></office:body></office:document-content>"
            ),
        },
        stored_first="mimetype",
    )


def rtf_bytes(seed: str) -> bytes:
    paras = "".join(f"\\pard\\sa120 {p}\\par\n" for p in _paragraphs(seed))
    return (
        "{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Arial;}}"
        "{\\stylesheet{\\s0 Normal;}{\\s1\\b\\fs36 heading 1;}}\n"
        f"\\pard\\s1\\outlinelevel0\\b\\fs36 Memo {seed}\\b0\\fs24\\par\n{paras}}}"
    ).encode("ascii")


_OCTET = "application/octet-stream"


def fixture_for(file_id: str) -> tuple[bytes, str, str] | None:
    """Return (content, content_type, filename) for a file id, or None."""
    # Office files as octet-stream: what Mattermost reports for many of them,
    # so the preview has to go by the extension.
    if file_id.startswith("devdocx"):
        return docx_bytes(file_id), _OCTET, f"{file_id}.docx"
    if file_id.startswith("devodt"):
        return odt_bytes(file_id), _OCTET, f"{file_id}.odt"
    if file_id.startswith("devxlsx"):
        return xlsx_bytes(file_id), _OCTET, f"{file_id}.xlsx"
    if file_id.startswith("devpptx"):
        return pptx_bytes(file_id), _OCTET, f"{file_id}.pptx"
    if file_id.startswith("devodp"):
        return odp_bytes(file_id), _OCTET, f"{file_id}.odp"
    if file_id.startswith("devrtf"):
        return rtf_bytes(file_id), _OCTET, f"{file_id}.rtf"
    if file_id.startswith("devimg"):
        return png_bytes(file_id), "image/png", f"{file_id}.png"
    if file_id.startswith("devpdf"):
        return pdf_bytes(file_id), "application/pdf", f"{file_id}.pdf"
    if file_id.startswith("devhtml"):
        return html_bytes(file_id), "text/html; charset=utf-8", f"{file_id}.html"
    if file_id.startswith("devmd"):
        return markdown_bytes(file_id), "text/markdown; charset=utf-8", f"{file_id}.md"
    if file_id.startswith("devyaml"):
        return yaml_bytes(file_id), "application/octet-stream", f"{file_id}.yaml"
    if file_id.startswith("devlog"):
        return log_bytes(file_id), "text/plain; charset=utf-8", f"{file_id}.log"
    return None
