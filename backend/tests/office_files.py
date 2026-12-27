from __future__ import annotations

import io
import struct
import zipfile
from email import message_from_bytes
from email.policy import HTTP

import httpx

FREE = 0xFFFFFFFF
END = 0xFFFFFFFE
FATSECT = 0xFFFFFFFD
STORAGE = 1
STREAM = 2
ROOT = 5

TRANSITIONAL_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
STRICT_REL = "http://purl.oclc.org/ooxml/officeDocument/relationships"
OOXML_CT = "application/vnd.openxmlformats-officedocument"
WORD_MAIN = f"{OOXML_CT}.wordprocessingml.document.main+xml"
PRESENTATION_MAIN = f"{OOXML_CT}.presentationml.presentation.main+xml"
WORKBOOK_MAIN = f"{OOXML_CT}.spreadsheetml.sheet.main+xml"
ODF = "application/vnd.oasis.opendocument"
WML = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
PML = "http://schemas.openxmlformats.org/presentationml/2006/main"
SML = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
WORD_ROOT = (
    f'<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="{WML}"><w:body/></w:document>'
)
PRESENTATION_ROOT = f'<p:presentation xmlns:p="{PML}"/>'
WORKBOOK_ROOT = f'<workbook xmlns="{SML}"/>'

type Pairs = dict[str, str] | list[tuple[str, str]]


def zip_bytes(
    entries: dict[str, str | bytes],
    *,
    method: int = zipfile.ZIP_DEFLATED,
    stored_first=None,
    methods: dict[str, int] | None = None,
) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", method) as zf:
        if stored_first:
            zf.writestr(stored_first, entries[stored_first], zipfile.ZIP_STORED)
        for name, data in entries.items():
            if name != stored_first:
                zf.writestr(name, data, (methods or {}).get(name))
    return buf.getvalue()


def _pairs(items: Pairs) -> list[tuple[str, str]]:
    return list(items.items()) if isinstance(items, dict) else items


def content_types(*, overrides: Pairs | None = None, defaults: Pairs | None = None) -> str:
    items = "".join(
        f'<Default Extension="{ext}" ContentType="{ct}"/>'
        for ext, ct in _pairs(defaults or {"rels": "application/xml", "xml": "application/xml"})
    )
    items += "".join(
        f'<Override PartName="{part}" ContentType="{ct}"/>' for part, ct in _pairs(overrides or {})
    )
    return (
        '<?xml version="1.0" encoding="UTF-8"?>'
        f'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">{items}'
        "</Types>"
    )


def rels(*relationships: tuple[str, str] | tuple[str, str, str]) -> str:
    items = ""
    for i, rel in enumerate(relationships, start=1):
        mode = f' TargetMode="{rel[2]}"' if len(rel) == 3 else ""
        items += f'<Relationship Id="rId{i}" Type="{rel[0]}" Target="{rel[1]}"{mode}/>'
    return (
        '<?xml version="1.0" encoding="UTF-8"?><Relationships'
        f' xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{items}'
        "</Relationships>"
    )


def ooxml(
    main_part: str = "word/document.xml",
    content_type: str = WORD_MAIN,
    *,
    rel_base: str = TRANSITIONAL_REL,
    target: str | None = None,
    main_xml: str | bytes | None = None,
    extra: dict[str, str | bytes] | None = None,
) -> bytes:
    if main_xml is None:
        folder = main_part.split("/", 1)[0]
        main_xml = {"ppt": PRESENTATION_ROOT, "xl": WORKBOOK_ROOT}.get(folder, WORD_ROOT)
    return zip_bytes(
        {
            "[Content_Types].xml": content_types(overrides={f"/{main_part}": content_type}),
            "_rels/.rels": rels((f"{rel_base}/officeDocument", target or main_part)),
            main_part: main_xml,
            **(extra or {}),
        }
    )


def odf(mimetype: str, *, manifest: str | None = "<manifest/>", extra=None) -> bytes:
    entries: dict[str, str | bytes] = {"mimetype": mimetype, "content.xml": "<doc/>"}
    if manifest is not None:
        entries["META-INF/manifest.xml"] = manifest
    entries.update(extra or {})
    return zip_bytes(entries, stored_first="mimetype")


ENCRYPTED_MANIFEST = (
    '<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0">'
    '<manifest:file-entry manifest:full-path="content.xml"><manifest:encryption-data/>'
    "</manifest:file-entry></manifest:manifest>"
)


def dir_entry(
    name: str,
    kind: int,
    *,
    left: int = FREE,
    right: int = FREE,
    child: int = FREE,
    start: int = END,
    size: int = 0,
    name_length: int | None = None,
    raw_name: bytes | None = None,
) -> bytes:
    encoded = raw_name if raw_name is not None else name.encode("utf-16-le") + b"\0\0"
    length = len(encoded) if name_length is None else name_length
    return (
        encoded.ljust(64, b"\0")[:64]
        + struct.pack("<HBB", length, kind, 1)
        + struct.pack("<III", left, right, child)
        + b"\0" * 36
        + struct.pack("<IQ", start, size)
    )


# A Word 97 FIB's first mini sector: wIdent 0xA5EC, the rest left zero.
FIB = struct.pack("<H", 0xA5EC).ljust(64, b"\0")


def root_entries(*names: str) -> list[bytes]:
    """A root storage whose children are streams, chained as right siblings.

    A WordDocument stream starts at mini sector 0, where `cfb` puts the FIB.
    """
    entries = [dir_entry("Root Entry", ROOT, child=1 if names else FREE)]
    for i, name in enumerate(names, start=1):
        word = {"start": 0, "size": len(FIB)} if name.upper() == "WORDDOCUMENT" else {}
        entries.append(dir_entry(name, STREAM, right=i + 1 if i < len(names) else FREE, **word))
    return entries


def cfb(
    entries: list[bytes],
    *,
    shift: int = 9,
    difat_in_sector: bool = False,
    mini_stream: bytes = FIB,
) -> bytes:
    """A compound file: sector 0 is the FAT, the directory follows from sector 1.

    With `difat_in_sector` the FAT's location sits in a DIFAT sector after the
    directory instead of in the header. `mini_stream` comes last, as the root
    entry's stream.
    """
    size = 1 << shift
    mini = mini_stream + b"\0" * (-len(mini_stream) % size)
    directory = b"".join(entries)
    directory += b"\0" * (-len(directory) % size)
    dir_sectors = max(len(directory) // size, 1)
    fat = [FATSECT] + [i + 2 for i in range(dir_sectors - 1)] + [END]
    difat_sector = dir_sectors + 1
    if difat_in_sector:
        fat.append(0xFFFFFFFC)
    if mini:
        mini_start = len(fat)
        mini_sectors = len(mini) // size
        fat += [mini_start + i + 1 for i in range(mini_sectors - 1)] + [END]
        directory = patch(directory, 0x74, "<IQ", mini_start, len(mini_stream))
    fat += [FREE] * (size // 4 - len(fat))
    header_difat = [FREE] * 109 if difat_in_sector else [0] + [FREE] * 108
    header = (
        bytes.fromhex("d0cf11e0a1b11ae1")
        + b"\0" * 16
        + struct.pack("<HHHHH", 0x3E, 3 if shift == 9 else 4, 0xFFFE, shift, 6)
        + b"\0" * 6
        + struct.pack(
            "<IIIIIIII", 0, 1, 1, 0, 4096, END, 0, difat_sector if difat_in_sector else END
        )
        + struct.pack("<I", 1 if difat_in_sector else 0)
        + struct.pack("<109I", *header_difat)
    )
    out = header.ljust(size, b"\0") + struct.pack(f"<{size // 4}I", *fat) + directory
    if difat_in_sector:
        out += struct.pack(f"<{size // 4}I", 0, *([FREE] * (size // 4 - 2)), END)
    return out + mini


def patch(data: bytes, offset: int, fmt: str, *values: int) -> bytes:
    buf = bytearray(data)
    struct.pack_into(fmt, buf, offset, *values)
    return bytes(buf)


def multipart_fields(request: httpx.Request) -> dict[str, tuple[str | None, bytes]]:
    head = f"Content-Type: {request.headers['content-type']}\r\n\r\n".encode()
    message = message_from_bytes(head + request.read(), policy=HTTP)
    fields = {}
    for part in message.iter_parts():
        name = part.get_param("name", header="content-disposition")
        fields[name] = (part.get_filename(), part.get_payload(decode=True))
    return fields
