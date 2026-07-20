"""Deterministic example attachments for the fake Mattermost server.

Dev-only tooling - lives outside the `waggle` package, never shipped. Given a
file id, it synthesises a self-contained example file so a connected fake-mm
(or the dev seed) can show working attachments in a local preview without a
real Mattermost. Type is chosen by id prefix:

    devimg*  -> PNG image   (two colour bands, colour derived from the id)
    devpdf*  -> single-page PDF
    devhtml* -> self-contained HTML report (inline CSS + inline-SVG chart)

Content is a pure function of the id, so the same card always renders the same
file. No third-party dependencies: the PNG and PDF are assembled by hand.
"""

from __future__ import annotations

import hashlib
import struct
import zlib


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
        b"<</Type/Page/Parent 2 0 R/MediaBox[0 0 480 200]"
        b"/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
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


def fixture_for(file_id: str) -> tuple[bytes, str, str] | None:
    """Return (content, content_type, filename) for a file id, or None."""
    if file_id.startswith("devimg"):
        return png_bytes(file_id), "image/png", f"{file_id}.png"
    if file_id.startswith("devpdf"):
        return pdf_bytes(file_id), "application/pdf", f"{file_id}.pdf"
    if file_id.startswith("devhtml"):
        return html_bytes(file_id), "text/html; charset=utf-8", f"{file_id}.html"
    return None
