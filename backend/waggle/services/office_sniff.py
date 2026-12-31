"""What an office attachment really is, by its bytes rather than its name.

LibreOffice picks its import filter by content, so a workbook named `.docx`
opens in Calc and HTML named `.docx` renders as a web page. This gate runs
before the converter and lets through only the families the preview is for.
Standard library only; every read and every loop is bounded, and a malformed
file classifies as unknown instead of raising.
"""

from __future__ import annotations

import base64
import binascii
import io
import re
import struct
import zipfile
import zlib
from collections.abc import Callable, Iterator
from enum import StrEnum
from typing import Literal, NamedTuple
from xml.parsers import expat


class Family(StrEnum):
    WORD_OOXML = "word-ooxml"
    PRESENTATION_OOXML = "presentation-ooxml"
    WORD_ODF = "word-odf"
    PRESENTATION_ODF = "presentation-odf"
    WORD_OLE = "word-ole"
    POWERPOINT_OLE = "powerpoint-ole"
    RTF = "rtf"
    ENCRYPTED = "encrypted"
    WORKBOOK = "workbook"
    UNKNOWN = "unknown"


RejectionCode = Literal["not-a-document", "password-protected"]


class _Element(NamedTuple):
    name: str
    depth: int
    attrs: dict[str, str]


class RejectedError(Exception):
    def __init__(self, code: RejectionCode) -> None:
        super().__init__(code)
        self.code: RejectionCode = code


_UPLOAD_EXTENSION = {
    Family.WORD_OOXML: "docx",
    Family.WORD_ODF: "odt",
    Family.WORD_OLE: "doc",
    Family.RTF: "rtf",
    Family.PRESENTATION_OOXML: "pptx",
    Family.PRESENTATION_ODF: "odp",
    Family.POWERPOINT_OLE: "ppt",
}
_WORD = frozenset({Family.WORD_OOXML, Family.WORD_ODF, Family.WORD_OLE, Family.RTF})
_PRESENTATION = frozenset(
    {Family.PRESENTATION_OOXML, Family.PRESENTATION_ODF, Family.POWERPOINT_OLE}
)
_ACCEPTS = {
    **dict.fromkeys(("doc", "docx", "odt", "rtf"), _WORD),
    **dict.fromkeys(("ppt", "pptx", "odp"), _PRESENTATION),
}

_KIB = 1024
_MIB = 1024 * _KIB

_MAX_ENTRIES = 5000
_MAX_TOTAL_UNCOMPRESSED = 200 * _MIB
_RATIO_CHECK_FROM = 1 * _MIB
_MAX_RATIO = 100
# A deck of a thousand slides lists every part: real ones reach 75 KiB.
_MAX_CONTENT_TYPES = 1 * _MIB
_MAX_RELS = 64 * _KIB
_MAX_RELS_PARTS = 4096
_MAX_RELS_TOTAL = 16 * _MIB
_MAX_MIMETYPE = 128
_MAX_MANIFEST = 256 * _KIB
# Word's root start tag alone carries dozens of namespace declarations.
_MAX_ROOT_PREFIX = 64 * _KIB
_ZIP_METHODS = frozenset({zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED})

_OFFICE_DOCUMENT_RELS = frozenset(
    {
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument",
        "http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument",
    }
)
_RELS_NS = "http://schemas.openxmlformats.org/package/2006/relationships"
_TYPES_NS = "http://schemas.openxmlformats.org/package/2006/content-types"
_MANIFEST_NS = "urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"
_OOXML_CT = "application/vnd.openxmlformats-officedocument"
# Exactly the strings LibreOffice's OOXML detector maps to a filter
# (oox/source/core/filterdetect.cxx); for any other it tries every import filter.
# Macro-enabled Word and PowerPoint are left out: no accepted extension fits them.
_CONTENT_TYPES = {
    **dict.fromkeys(
        (
            f"{_OOXML_CT}.wordprocessingml.document.main+xml",
            f"{_OOXML_CT}.wordprocessingml.template.main+xml",
        ),
        Family.WORD_OOXML,
    ),
    **dict.fromkeys(
        (
            f"{_OOXML_CT}.presentationml.presentation.main+xml",
            f"{_OOXML_CT}.presentationml.slideshow.main+xml",
            f"{_OOXML_CT}.presentationml.template.main+xml",
        ),
        Family.PRESENTATION_OOXML,
    ),
    **dict.fromkeys(
        (
            f"{_OOXML_CT}.spreadsheetml.sheet.main+xml",
            f"{_OOXML_CT}.spreadsheetml.template.main+xml",
            "application/vnd.ms-excel.sheet.macroEnabled.main+xml",
            "application/vnd.ms-excel.template.macroEnabled.main+xml",
            "application/vnd.ms-excel.sheet.binary.macroEnabled.main",
        ),
        Family.WORKBOOK,
    ),
}
_PART_SEGMENT = re.compile(r"[A-Za-z0-9._~-]+")

_CHUNK = 64 * _KIB
# What one scan may inflate and parse, and what expat may hold as one token.
_MAX_SCANNED_XML = 64 * _MIB
_MAX_XML_TOKEN = 8 * _MIB
_MAX_XML_DEPTH = 256
_MAX_XML_NAMES = 10_000
_XML_ITEM_COST = 32
_MAX_SVG_STYLE = 1 * _MIB
_MAX_SVG_EXTENSIONS = 16
_XML_SNIFF = 512
_MAX_EMBEDDED = 32 * _MIB
_MAX_EMBEDDED_DEPTH = 3
# How libxml2 recognises an XML part that is neither UTF-8 nor UTF-16 with a BOM.
_XML_OTHER_ENCODINGS = (
    b"<\x00",
    b"\x00<",
    b"\x00\x00\x00<",
    b"\x00\x00<\x00",
    b"Lo\xa7\x94",
)
_UTF16_BOMS = (b"\xff\xfe", b"\xfe\xff")
# LibreOffice sniffs a picture as SVG from its first 8 KiB, gunzipped if need be.
_SVG_SNIFF = 8 * _KIB
_GZIP_MAGIC = b"\x1f\x8b"
_GZIP_WBITS = 16 + zlib.MAX_WBITS
_RASTER_DATA_RE = re.compile(r"data:image/(?:png|jpeg|gif|webp);base64,", re.IGNORECASE)
_RASTER_MAGICS = (b"\x89PNG\r\n\x1a\n", b"\xff\xd8\xff", b"GIF87a", b"GIF89a")
# Base64 characters for the decoded bytes LibreOffice sniffs for SVG.
_SVG_SNIFF_B64 = (_SVG_SNIFF + 2) // 3 * 4
_CSS_URL_RE = re.compile(r"url\s*\(\s*['\"]?", re.IGNORECASE)
_SVG_DATA_RE = re.compile(r"data:image/svg", re.IGNORECASE)
_CSS_IMPORT_RE = re.compile(r"@import", re.IGNORECASE)
# The main part's root element as "namespace local-name", transitional and strict.
_OOXML_ROOTS = {
    Family.WORD_OOXML: frozenset(
        {
            "http://schemas.openxmlformats.org/wordprocessingml/2006/main document",
            "http://purl.oclc.org/ooxml/wordprocessingml/main document",
        }
    ),
    Family.PRESENTATION_OOXML: frozenset(
        {
            "http://schemas.openxmlformats.org/presentationml/2006/main presentation",
            "http://purl.oclc.org/ooxml/presentationml/main presentation",
        }
    ),
}

_ODF = "application/vnd.oasis.opendocument."
_ODF_MIMETYPES = {
    **dict.fromkeys(("text", "text-template"), Family.WORD_ODF),
    **dict.fromkeys(("presentation", "presentation-template"), Family.PRESENTATION_ODF),
}

_XML_ENCODING_RE = re.compile(rb"""^(?:\xef\xbb\xbf)?<\?xml[^>]*encoding\s*=\s*["']([^"']*)""")
_UTF8_NAMES = frozenset({"utf-8", "utf8"})

_ZIP_ERRORS = (
    zipfile.BadZipFile,
    zipfile.LargeZipFile,
    ValueError,
    OSError,
    EOFError,
    NotImplementedError,
    RuntimeError,
    KeyError,
    zlib.error,
    struct.error,
)

_CFB_SIGNATURE = bytes.fromhex("d0cf11e0a1b11ae1")
_MAX_REGULAR_SECTOR = 0xFFFFFFFA
_END_OF_CHAIN = 0xFFFFFFFE
_NO_STREAM = 0xFFFFFFFF
_CFB_STREAM = 2
_MINI_SECTOR = 64
_MINI_CUTOFF = 4096
# wIdent of Word 97 and later, and of Word 6/95: both open in Writer.
_WORD_FIB_MAGICS = frozenset(struct.pack("<H", ident) for ident in (0xA5EC, 0xA5DC))
_CFB_STREAM_FAMILIES = {
    "WORDDOCUMENT": Family.WORD_OLE,
    "POWERPOINT DOCUMENT": Family.POWERPOINT_OLE,
    "WORKBOOK": Family.WORKBOOK,
    "BOOK": Family.WORKBOOK,
}
# Root entries other LibreOffice importers recognise a compound file by.
_CFB_FOREIGN = frozenset(
    {"VISIODOCUMENT", "CONTENTS", "QUILL", "MATOST", "EQUATION NATIVE", *_CFB_STREAM_FAMILIES}
)
_CFB_OWN = {Family.WORD_OLE: "WORDDOCUMENT", Family.POWERPOINT_OLE: "POWERPOINT DOCUMENT"}


class _MalformedError(Exception):
    pass


def upload_extension(extension: str, data: bytes) -> str:
    """The extension to upload `data` under, when its content fits `extension`.

    An RTF named `.doc` comes back as `rtf`: the converter gets what the bytes
    are, not what the name says. Raises `RejectedError` otherwise.
    """
    family = classify(data)
    if family is Family.ENCRYPTED:
        raise RejectedError("password-protected")
    if family in _ACCEPTS.get(extension, ()):
        return _UPLOAD_EXTENSION[family]
    raise RejectedError("not-a-document")


def classify(data: bytes) -> Family:
    if data.startswith(b"PK\x03\x04"):
        return _classify_zip(data)
    if data.startswith(_CFB_SIGNATURE):
        try:
            return _classify_cfb(data)
        except _MalformedError:
            return Family.UNKNOWN
    if data.startswith(b"{\\rtf"):
        return Family.RTF
    return Family.UNKNOWN


def _classify_zip(data: bytes) -> Family:
    # zipfile builds an object per central-directory record before any guard
    # here can count them, and every record starts with this signature.
    if data.count(b"PK\x01\x02") > _MAX_ENTRIES:
        return Family.UNKNOWN
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            members = _guarded_members(zf, data)
            if members is None:
                return Family.UNKNOWN
            names = {name.lower() for name in members}
            has_ooxml = "[content_types].xml" in names
            has_odf = "mimetype" in names
            if has_ooxml == has_odf:
                return Family.UNKNOWN
            if has_ooxml:
                return _classify_ooxml(zf, members)
            return _classify_odf(zf, members)
    except (*_ZIP_ERRORS, _MalformedError):
        return Family.UNKNOWN


def _guarded_members(zf: zipfile.ZipFile, data: bytes) -> dict[str, zipfile.ZipInfo] | None:
    infos = zf.infolist()
    if sum(info.file_size for info in infos) > _MAX_TOTAL_UNCOMPRESSED:
        return None
    members: dict[str, zipfile.ZipInfo] = {}
    seen: set[str] = set()
    for info in infos:
        if (
            info.flag_bits & 0x1
            # bzip2, lzma and the rest would decompress without an output bound.
            or info.compress_type not in _ZIP_METHODS
            # Deflate never grows data by this much, so the declared size is a lie.
            or info.compress_size > info.file_size + info.file_size // 100 + 1024
            # zipfile cuts a name at a NUL byte; LibreOffice does not.
            or info.filename != info.orig_filename
        ):
            return None
        key = info.filename.lower()
        # Two members with one name: the gate and LibreOffice could read different ones.
        if key in seen:
            return None
        seen.add(key)
        members[info.filename] = info
    if not _members_are_disjoint(data, infos, zf.start_dir):
        return None
    return members


def _members_are_disjoint(data: bytes, infos: list[zipfile.ZipInfo], end: int) -> bool:
    # zipfile only warns when two central records share local bytes, so the gate
    # and LibreOffice could read different data for one member.
    taken = 0
    for info in sorted(infos, key=lambda i: i.header_offset):
        start = info.header_offset
        if start < taken or start + 30 > end:
            return False
        signature, name_length, extra_length = struct.unpack_from("<4s22xHH", data, start)
        name = data[start + 30 : start + 30 + name_length]
        encoding = "utf-8" if info.flag_bits & 0x800 else "cp437"
        if signature != b"PK\x03\x04" or name.decode(encoding) != info.orig_filename:
            return False
        taken = start + 30 + name_length + extra_length + info.compress_size
        if taken > end:
            return False
    return True


def _member(members: dict[str, zipfile.ZipInfo], name: str) -> zipfile.ZipInfo:
    # LibreOffice opens package parts by their exact name, letter case included.
    if name not in members:
        raise _MalformedError
    return members[name]


def _check_ratio(compressed: int, size: int) -> None:
    # Only for what the gate inflates whole; the total cap covers what it never reads.
    if size >= _RATIO_CHECK_FROM and size > _MAX_RATIO * max(compressed, 1):
        raise _MalformedError


def _read_member(zf: zipfile.ZipFile, info: zipfile.ZipInfo, cap: int) -> bytes:
    _check_ratio(info.compress_size, info.file_size)
    # A sized read bounds every decompress call too; a bare read() asks for 1 GiB.
    with zf.open(info) as f:
        data = f.read(cap + 1)
    if len(data) > cap:
        raise _MalformedError
    return data


def _read_prefix(zf: zipfile.ZipFile, info: zipfile.ZipInfo, size: int) -> bytes:
    """The first `size` bytes of a member, unchecked by CRC since the rest stays unread."""
    with zf.open(info) as f:
        return f.read(size)


def _check_xml_bytes(part: bytes) -> None:
    if b"\x00" in part:
        raise _MalformedError
    m = _XML_ENCODING_RE.match(part)
    if m and m.group(1).decode("ascii", "replace").lower() not in _UTF8_NAMES:
        raise _MalformedError


def _refuse_doctype(*_args: object) -> None:
    # A DOCTYPE is the only place an ENTITY can be declared.
    raise _MalformedError


def _elements(part: bytes) -> list[_Element]:
    """Every element of a small XML part in order, named "namespace}local"."""
    _check_xml_bytes(part)
    parser = expat.ParserCreate(namespace_separator="}")
    elements: list[_Element] = []
    depth = 0

    def start(name: str, attrs: dict[str, str]) -> None:
        nonlocal depth
        elements.append(_Element(name, depth, attrs))
        depth += 1

    def end(_name: str) -> None:
        nonlocal depth
        depth -= 1

    parser.StartDoctypeDeclHandler = _refuse_doctype
    parser.StartElementHandler = start
    parser.EndElementHandler = end
    try:
        parser.Parse(part, True)
    except expat.ExpatError:
        raise _MalformedError from None
    return elements


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def _children(part: bytes, root: str) -> list[_Element]:
    # LibreOffice reads only direct children of the root; anything nested is
    # refused rather than guessing which of it its detector would still follow.
    elements = _elements(part)
    if elements[0].name != root or any(e.depth > 1 for e in elements):
        raise _MalformedError
    return elements[1:]


def _part_name(target: str) -> str | None:
    """The part a relationship Target names, when no URI resolution could change it."""
    path = target.removeprefix("/")
    segments = path.split("/")
    if all(_PART_SEGMENT.fullmatch(s) and s not in (".", "..") for s in segments):
        return "/" + path
    return None


def _classify_ooxml(zf: zipfile.ZipFile, members: dict[str, zipfile.ZipInfo]) -> Family:
    rels_info = _member(members, "_rels/.rels")
    types_info = _member(members, "[Content_Types].xml")
    rels = _children(_read_member(zf, rels_info, _MAX_RELS), f"{_RELS_NS}}}Relationships")
    main = [
        attrs
        for name, _depth, attrs in rels
        if name == f"{_RELS_NS}}}Relationship" and attrs.get("Type") in _OFFICE_DOCUMENT_RELS
    ]
    if len(main) != 1 or main[0].get("TargetMode", "Internal") != "Internal":
        return Family.UNKNOWN
    part_name = _part_name(main[0].get("Target", ""))
    if part_name is None:
        return Family.UNKNOWN
    part_info = _member(members, part_name[1:])

    types = _children(_read_member(zf, types_info, _MAX_CONTENT_TYPES), f"{_TYPES_NS}}}Types")
    family = _main_part_family(types, part_name)
    if family in _OOXML_ROOTS:
        root = _root_element(_read_prefix(zf, part_info, _MAX_ROOT_PREFIX))
        if root not in _OOXML_ROOTS[family]:
            return Family.UNKNOWN
        _refuse_alt_chunks(zf, members)
        if family is Family.WORD_OOXML:
            _refuse_alt_chunk_elements(zf, members, [_MAX_SCANNED_XML])
        _refuse_external_svg(zf, members, *_ooxml_svg(types), [_MAX_SCANNED_XML])
        _refuse_hostile_embedded(zf, members)
    return family


def _ooxml_svg(types: list[_Element]) -> tuple[set[str], set[str]]:
    """The part names and the extensions the content types declare as SVG."""
    parts = {
        attrs.get("PartName", "").lstrip("/").lower()
        for name, _depth, attrs in types
        if name == f"{_TYPES_NS}}}Override" and "svg" in attrs.get("ContentType", "").lower()
    }
    extensions = {
        attrs.get("Extension", "").lower()
        for name, _depth, attrs in types
        if name == f"{_TYPES_NS}}}Default" and "svg" in attrs.get("ContentType", "").lower()
    }
    if len(extensions) > _MAX_SVG_EXTENSIONS:
        raise _MalformedError
    return parts, extensions


def _odf_svg(manifest: list[_Element]) -> set[str]:
    return {
        attrs.get(f"{_MANIFEST_NS}}}full-path", "").lower()
        for name, _depth, attrs in manifest
        if "svg" in attrs.get(f"{_MANIFEST_NS}}}media-type", "").lower()
    }


def _refuse_alt_chunks(zf: zipfile.ZipFile, members: dict[str, zipfile.ZipInfo]) -> None:
    # An altChunk imports HTML, whose <img src="file:///..."> the converter embeds.
    parts = [info for name, info in members.items() if name.lower().endswith(".rels")]
    if len(parts) > _MAX_RELS_PARTS:
        raise _MalformedError
    budget = _MAX_RELS_TOTAL
    for info in parts:
        part = _read_member(zf, info, _MAX_RELS)
        budget -= len(part)
        if budget < 0:
            raise _MalformedError
        for _name, _depth, attrs in _elements(part):
            if any("afchunk" in value.lower() for value in attrs.values()):
                raise _MalformedError


def _refuse_alt_chunk_elements(
    zf: zipfile.ZipFile, members: dict[str, zipfile.ZipInfo], budget: list[int]
) -> None:
    # LibreOffice imports a w:altChunk whatever the type of its relationship and
    # the name of its part, so the element is what to find, in every member its
    # parser could read as XML. One that expat cannot read the same way is refused.
    for info in members.values():
        head = _read_prefix(zf, info, _XML_SNIFF)
        if head.startswith(_XML_OTHER_ENCODINGS):
            raise _MalformedError
        text = head.removeprefix(b"\xef\xbb\xbf").lstrip(b" \t\r\n")
        if head.startswith(_UTF16_BOMS) or text.startswith(b"<") or (head and not text):
            _scan_for_alt_chunk(zf, info, budget)


def _scan_for_alt_chunk(zf: zipfile.ZipFile, info: zipfile.ZipInfo, budget: list[int]) -> None:
    # No namespace processing: LibreOffice's parser reads on past an unbound prefix.
    parser = _scan_parser()

    def start(name: str, _attrs: dict[str, str]) -> None:
        if name.rpartition(":")[2] == "altChunk":
            raise _MalformedError

    _parse_streamed(parser, _xml_bytes(zf, info, budget), budget, start)


def _xml_bytes(zf: zipfile.ZipFile, info: zipfile.ZipInfo, budget: list[int]) -> Iterator[bytes]:
    """The member's bytes in bounded chunks: UTF-8, or UTF-16 behind its BOM."""
    with zf.open(info) as f:
        piece = f.read(_CHUNK)
        utf16 = piece.startswith(_UTF16_BOMS)
        if not utf16:
            _check_xml_bytes(piece)
        while piece:
            budget[0] -= len(piece)
            if budget[0] < 0 or (not utf16 and b"\x00" in piece):
                raise _MalformedError
            yield piece
            piece = f.read(_CHUNK)


class _EmbeddedBudget(NamedTuple):
    size: list[int]
    entries: list[int]
    scan: list[int]


def _refuse_hostile_embedded(zf: zipfile.ZipFile, members: dict[str, zipfile.ZipInfo]) -> None:
    # LibreOffice imports a member that is itself a zip package as an embedded
    # document, so it gets the reference checks of the document around it.
    budget = _EmbeddedBudget([_MAX_EMBEDDED], [_MAX_ENTRIES], [_MAX_SCANNED_XML])
    _scan_embedded(zf, members, budget, 1)


def _scan_embedded(
    zf: zipfile.ZipFile, members: dict[str, zipfile.ZipInfo], budget: _EmbeddedBudget, depth: int
) -> None:
    for info in members.values():
        if _read_prefix(zf, info, 2) != b"PK":
            continue
        if depth > _MAX_EMBEDDED_DEPTH:
            raise _MalformedError
        data = _read_member(zf, info, budget.size[0])
        budget.size[0] -= len(data)
        # As in _classify_zip: zipfile builds an object per record before any guard.
        if data.count(b"PK\x01\x02") > budget.entries[0]:
            raise _MalformedError
        with zipfile.ZipFile(io.BytesIO(data)) as inner:
            inner_members = _guarded_members(inner, data)
            if inner_members is None:
                raise _MalformedError
            budget.entries[0] -= len(inner_members) + 1
            _refuse_alt_chunk_elements(inner, inner_members, budget.scan)
            declared = _declared_svg(inner, inner_members)
            _refuse_external_svg(inner, inner_members, *declared, budget.scan)
            _scan_embedded(inner, inner_members, budget, depth + 1)


def _declared_svg(
    zf: zipfile.ZipFile, members: dict[str, zipfile.ZipInfo]
) -> tuple[set[str], set[str]]:
    """What an embedded package's content types and manifest declare as SVG.

    Both parts are XML, so the altChunk scan has charged them to the budget.
    """
    parts: set[str] = set()
    extensions: set[str] = set()
    names = {name.lower() for name in members}
    if "[content_types].xml" in names:
        types = _read_member(zf, _member(members, "[Content_Types].xml"), _MAX_CONTENT_TYPES)
        parts, extensions = _ooxml_svg(_children(types, f"{_TYPES_NS}}}Types"))
    if "meta-inf/manifest.xml" in names:
        manifest = _read_member(zf, _member(members, "META-INF/manifest.xml"), _MAX_MANIFEST)
        parts |= _odf_svg(_elements(manifest))
    return parts, extensions


def _has_extension(part_name: str, extension: str) -> bool:
    # LibreOffice's test, letter case included: the name ends in "." and the extension.
    cut = len(part_name) - len(extension)
    return cut > 0 and part_name[cut - 1] == "." and part_name[cut:] == extension


def _main_part_family(types: list[_Element], part_name: str) -> Family:
    """The family the content-type table gives the main part, if it gives only one.

    LibreOffice lets the last exactly matching Override win and otherwise falls
    back to the first matching Default. Every table on which order or letter case
    could change that reading is refused, so neither matters here.
    """
    overrides: list[str] = []
    defaults: list[str] = []
    for name, _depth, attrs in types:
        content_type = attrs.get("ContentType", "")
        if name == f"{_TYPES_NS}}}Override":
            part = attrs.get("PartName", "")
            if part == part_name:
                overrides.append(content_type)
            elif part.lower() == part_name.lower():
                return Family.UNKNOWN
        elif name == f"{_TYPES_NS}}}Default":
            extension = attrs.get("Extension", "")
            if _has_extension(part_name, extension):
                defaults.append(content_type)
            elif _has_extension(part_name.lower(), extension.lower()):
                return Family.UNKNOWN
    if len(overrides) > 1 or len(defaults) > 1:
        return Family.UNKNOWN
    default = _CONTENT_TYPES.get(defaults[0]) if defaults else None
    if not overrides:
        return default or Family.UNKNOWN
    override = _CONTENT_TYPES.get(overrides[0])
    if override is None or (default is not None and default is not override):
        return Family.UNKNOWN
    return override


class _RootFoundError(Exception):
    pass


def _root_element(prefix: bytes) -> str:
    """The root element of an XML prefix, as "namespace local-name".

    Parsing stops at the root's start tag, so the rest of a large part is never
    parsed. A DOCTYPE is refused.
    """
    _check_xml_bytes(prefix)
    parser = expat.ParserCreate(namespace_separator=" ")

    def start(name: str, _attrs) -> None:
        raise _RootFoundError(name)

    parser.StartDoctypeDeclHandler = _refuse_doctype
    parser.StartElementHandler = start
    try:
        parser.Parse(prefix, False)
    except _RootFoundError as found:
        return found.args[0]
    except expat.ExpatError:
        raise _MalformedError from None
    # The prefix ends before the root's start tag is complete.
    raise _MalformedError


def _classify_odf(zf: zipfile.ZipFile, members: dict[str, zipfile.ZipInfo]) -> Family:
    # LibreOffice takes the media type byte for byte, untrimmed.
    mimetype = _read_member(zf, _member(members, "mimetype"), _MAX_MIMETYPE).decode("ascii")
    svg_parts: set[str] = set()
    if any(name.lower() == "meta-inf/manifest.xml" for name in members):
        manifest_info = _member(members, "META-INF/manifest.xml")
        manifest = _elements(_read_member(zf, manifest_info, _MAX_MANIFEST))
        if any(_local(name) == "encryption-data" for name, _depth, _attrs in manifest):
            return Family.ENCRYPTED
        # LibreOffice refuses a package whose manifest gives the root another media type.
        if any(
            name == f"{_MANIFEST_NS}}}file-entry"
            and attrs.get(f"{_MANIFEST_NS}}}full-path") == "/"
            and attrs.get(f"{_MANIFEST_NS}}}media-type") != mimetype
            for name, _depth, attrs in manifest
        ):
            return Family.UNKNOWN
        svg_parts = _odf_svg(manifest)
    if not mimetype.startswith(_ODF):
        return Family.UNKNOWN
    kind = mimetype.removeprefix(_ODF)
    if kind.startswith("spreadsheet"):
        return Family.WORKBOOK
    family = _ODF_MIMETYPES.get(kind, Family.UNKNOWN)
    if family is not Family.UNKNOWN:
        _refuse_external_svg(zf, members, svg_parts, set(), [_MAX_SCANNED_XML])
        _refuse_hostile_embedded(zf, members)
    return family


def _refuse_external_svg(
    zf: zipfile.ZipFile,
    members: dict[str, zipfile.ZipInfo],
    svg_parts: set[str],
    svg_extensions: set[str],
    budget: list[int],
) -> None:
    """Refuse any SVG whose references reach outside itself.

    LibreOffice loads the target of an SVG <image> from disk, and judges a
    picture SVG by content, so every member is sniffed, not only `.svg` ones.
    """
    # A Default applies to every name that ends in "." and its extension, dots included.
    suffixes = (".svg", ".svgz", *(f".{extension}" for extension in svg_extensions))
    for name, info in members.items():
        lower = name.lower()
        if lower.endswith(suffixes) or lower in svg_parts:
            _scan_svg(zf, info, budget)
        elif _sniffs_as_svg(zf, info):
            if lower.endswith((".xml", ".rels")):
                _scan_svg_as_svgio(zf, info, budget)
            else:
                _scan_svg(zf, info, budget)


def _sniffs_as_svg(zf: zipfile.ZipFile, info: zipfile.ZipInfo) -> bool:
    head = _read_prefix(zf, info, _SVG_SNIFF)
    if head.startswith(_GZIP_MAGIC):
        try:
            head = zlib.decompressobj(_GZIP_WBITS).decompress(head, _SVG_SNIFF)
        except zlib.error:
            return True
    return _head_sniffs_as_svg(head)


def _head_sniffs_as_svg(head: bytes) -> bool:
    return b"<svg" in head[:_SVG_SNIFF] or all(
        s in head[:256] for s in (b"<?xml", b"version", b"DOCTYPE", b"svg")
    )


def _svg_bytes(zf: zipfile.ZipFile, info: zipfile.ZipInfo, budget: list[int]) -> Iterator[bytes]:
    """The member's bytes in bounded chunks, gunzipped when it is an svgz."""
    _check_ratio(info.compress_size, info.file_size)
    with zf.open(info) as f:
        raw = f.read(_CHUNK)
        gz = zlib.decompressobj(_GZIP_WBITS) if raw.startswith(_GZIP_MAGIC) else None
        read = inflated = 0
        while raw:
            read += len(raw)
            data = raw
            while True:
                # One piece at a time: each is counted before the next is inflated.
                piece = data if gz is None else gz.decompress(data, _CHUNK)
                inflated += len(piece)
                budget[0] -= len(piece)
                if budget[0] < 0:
                    raise _MalformedError
                _check_ratio(read, inflated)
                yield piece
                if gz is None or not gz.unconsumed_tail:
                    break
                data = gz.unconsumed_tail
            raw = f.read(_CHUNK)
    if gz is not None and (not gz.eof or gz.unused_data):
        raise _MalformedError


def _is_local_reference(value: str, pos: int = 0) -> bool:
    if value.startswith("#", pos):
        return True
    # svgio decodes any image data URI and lets the graphic filter sniff the
    # bytes, so an SVG behind data:image/png would be read; check the magic.
    m = _RASTER_DATA_RE.match(value, pos)
    if m is None:
        return False
    # A window, not the rest of the value: a value can hold many references.
    window = value[m.end() : m.end() + 2 * _SVG_SNIFF_B64]
    encoded = "".join(window.split())[:_SVG_SNIFF_B64]
    if len(encoded) < _SVG_SNIFF_B64 and len(window) == 2 * _SVG_SNIFF_B64:
        return False
    try:
        head = base64.b64decode(encoded, validate=True)
    except binascii.Error:
        return False
    raster = head.startswith(_RASTER_MAGICS) or (head[:4] == b"RIFF" and head[8:12] == b"WEBP")
    return raster and not _head_sniffs_as_svg(head)


def _check_svg_value(value: str, *, css: bool) -> None:
    if _SVG_DATA_RE.search(value) or (css and (_CSS_IMPORT_RE.search(value) or "\\" in value)):
        raise _MalformedError
    for m in _CSS_URL_RE.finditer(value):
        if not _is_local_reference(value, m.end()):
            raise _MalformedError


def _scan_svg(zf: zipfile.ZipFile, info: zipfile.ZipInfo, budget: list[int]) -> None:
    # A streaming expat parse, not a byte regex: it decodes entities, character
    # references and CDATA the way LibreOffice's parser will, across chunk edges.
    # Every href or src must be a fragment or a raster data URI, every url() too,
    # and CSS may not @import or escape. Anything expat cannot parse is refused.
    parser = _scan_parser(namespaces=True)
    style: list[str] | None = None
    style_size = 0

    def instruction(target: str, _data: str) -> None:
        if target.lower() == "xml-stylesheet":
            raise _MalformedError

    def start(name: str, attrs: dict[str, str]) -> None:
        nonlocal style, style_size
        for key, value in attrs.items():
            local = _local(key).lower()
            if local in ("href", "src") and not _is_local_reference(value):
                raise _MalformedError
            _check_svg_value(value, css=local == "style")
        if _local(name).lower() == "style":
            style, style_size = [], 0

    def text(data: str) -> None:
        nonlocal style_size
        if style is not None:
            style_size += len(data)
            if style_size > _MAX_SVG_STYLE:
                raise _MalformedError
            style.append(data)

    def end(name: str) -> None:
        nonlocal style
        if _local(name).lower() == "style" and style is not None:
            _check_svg_value("".join(style), css=True)
            style = None

    parser.ProcessingInstructionHandler = instruction
    parser.CharacterDataHandler = text
    _parse_streamed(parser, _svg_bytes(zf, info, budget), budget, start, end)


def _svgio_name(qname: str) -> str:
    return qname.removeprefix("svg:").lower()


def _scan_svg_as_svgio(zf: zipfile.ZipFile, info: zipfile.ZipInfo, budget: list[int]) -> None:
    # An XML part LibreOffice would also sniff as SVG, such as an ODF content.xml
    # full of draw:image links. svgio parses without namespaces, keys elements and
    # attributes by raw name minus an "svg:" prefix, and only image and feImage
    # load anything, wherever they sit in the tree. Check exactly those.
    parser = _scan_parser()

    def start(name: str, attrs: dict[str, str]) -> None:
        if _svgio_name(name) in ("image", "feimage") and any(
            _svgio_name(key) in ("href", "xlink:href") and not _is_local_reference(value)
            for key, value in attrs.items()
        ):
            raise _MalformedError

    _parse_streamed(parser, _svg_bytes(zf, info, budget), budget, start)


def _refuse_internal_subset(
    _name: str, _system: str | None, _public: str | None, internal: bool
) -> None:
    # Its declarations fill expat's tables without reaching any handler.
    if internal:
        raise _MalformedError


def _ignore(*_args: object) -> None:
    pass


def _scan_parser(*, namespaces: bool = False) -> expat.XMLParserType:
    """A parser for a member of any size; _parse_streamed bounds what it keeps."""
    parser = expat.ParserCreate(namespace_separator="}" if namespaces else None, intern={})
    parser.StartDoctypeDeclHandler = _refuse_internal_subset
    # A handler makes expat report prefixes, which puts them in `intern` to be counted.
    parser.StartNamespaceDeclHandler = _ignore
    return parser


def _parse_streamed(
    parser: expat.XMLParserType,
    pieces: Iterator[bytes],
    budget: list[int],
    start: Callable[[str, dict[str, str]], None],
    end: Callable[[str], None] | None = None,
) -> None:
    # expat keeps every open element, every distinct name and an unfinished token
    # with all its attributes, so each of those is capped, not only the bytes.
    depth = fed = assignments = 0

    def counted_start(name: str, attrs: dict[str, str]) -> None:
        nonlocal depth
        depth += 1
        # An element or attribute costs a callback however few bytes it takes.
        budget[0] -= _XML_ITEM_COST * (1 + len(attrs))
        if depth > _MAX_XML_DEPTH or budget[0] < 0:
            raise _MalformedError
        start(name, attrs)

    def counted_end(name: str) -> None:
        nonlocal depth
        depth -= 1
        if end is not None:
            end(name)

    parser.StartElementHandler = counted_start
    parser.EndElementHandler = counted_end
    try:
        for piece in pieces:
            parser.Parse(piece, False)
            fed += len(piece)
            unfinished = fed - parser.CurrentByteIndex
            # A long token is one value, such as a data URI, not thousands of attributes.
            assignments = assignments + piece.count(b"=") if unfinished > _CHUNK else 0
            if (
                unfinished > _MAX_XML_TOKEN
                or assignments > _MAX_XML_NAMES
                or len(parser.intern) > _MAX_XML_NAMES
            ):
                raise _MalformedError
        parser.Parse(b"", True)
    except expat.ExpatError:
        raise _MalformedError from None


def _classify_cfb(data: bytes) -> Family:
    if len(data) < 512:
        raise _MalformedError
    sector_shift, mini_shift = struct.unpack_from("<HH", data, 0x1E)
    mini_cutoff = struct.unpack_from("<I", data, 0x38)[0]
    if sector_shift not in (9, 12) or mini_shift != 6 or mini_cutoff != _MINI_CUTOFF:
        raise _MalformedError
    sector_size = 1 << sector_shift
    sector_count = (len(data) - sector_size) // sector_size
    if sector_count <= 0:
        raise _MalformedError

    def sector(n: int) -> bytes:
        if n >= sector_count:
            raise _MalformedError
        start = (n + 1) * sector_size
        return data[start : start + sector_size]

    per_sector = sector_size // 4
    fat_sectors = _fat_sectors(data, sector, per_sector, sector_count)

    def next_sector(n: int) -> int:
        index, offset = divmod(n, per_sector)
        if index >= len(fat_sectors):
            raise _MalformedError
        return struct.unpack_from("<I", sector(fat_sectors[index]), offset * 4)[0]

    directory = bytearray()
    current = struct.unpack_from("<I", data, 0x30)[0]
    seen: set[int] = set()
    while current != _END_OF_CHAIN:
        if current > _MAX_REGULAR_SECTOR or current in seen:
            raise _MalformedError
        seen.add(current)
        directory += sector(current)
        current = next_sector(current)

    root, entries = _root_entries(bytes(directory))
    family = _family_of_entries(entries)
    if family is Family.WORD_OLE:
        stream = entries["WORDDOCUMENT"]
        if not 2 <= stream.size <= len(data):
            raise _MalformedError
        if stream.size >= _MINI_CUTOFF:
            head = sector(stream.start)[:2]
        else:
            # A small stream lives in the mini stream, which is the root entry's own stream.
            offset = stream.start * _MINI_SECTOR
            if offset + 2 > root.size or root.size > len(data):
                raise _MalformedError
            current = root.start
            for _ in range(offset // sector_size):
                current = next_sector(current)
            head = sector(current)[offset % sector_size :][:2]
        if head not in _WORD_FIB_MAGICS:
            return Family.UNKNOWN
    return family


def _fat_sectors(data: bytes, sector, per_sector: int, sector_count: int) -> list[int]:
    """Where the FAT lives: the header's 109 DIFAT slots, then the DIFAT chain,
    bounded by the declared FAT size.
    """
    declared = struct.unpack_from("<I", data, 0x2C)[0]
    if declared > sector_count:
        raise _MalformedError
    header = struct.unpack_from("<109I", data, 0x4C)
    fat = [s for s in header if s <= _MAX_REGULAR_SECTOR][:declared]
    budget = -(-(declared - len(fat)) // (per_sector - 1))
    current = struct.unpack_from("<I", data, 0x44)[0]
    while len(fat) < declared:
        if current > _MAX_REGULAR_SECTOR or budget == 0:
            raise _MalformedError
        budget -= 1
        entries = struct.unpack(f"<{per_sector}I", sector(current))
        fat += [s for s in entries[:-1] if s <= _MAX_REGULAR_SECTOR]
        current = entries[-1]
    return fat[:declared]


class _DirEntry(NamedTuple):
    name: str
    kind: int
    left: int
    right: int
    child: int
    start: int
    size: int


def _root_entries(directory: bytes) -> tuple[_DirEntry, dict[str, _DirEntry]]:
    """The root entry, and its children by upper-cased name."""
    count = len(directory) // 128
    if count == 0:
        raise _MalformedError

    def entry(i: int) -> _DirEntry:
        raw = directory[i * 128 : (i + 1) * 128]
        name_length = struct.unpack_from("<H", raw, 0x40)[0]
        if name_length > 64 or name_length % 2:
            raise _MalformedError
        try:
            name = raw[: max(name_length - 2, 0)].decode("utf-16-le")
        except UnicodeDecodeError:
            raise _MalformedError from None
        left, right, child = struct.unpack_from("<III", raw, 0x44)
        start, size = struct.unpack_from("<IQ", raw, 0x74)
        return _DirEntry(name.upper(), raw[0x42], left, right, child, start, size)

    root = entry(0)
    children: dict[str, _DirEntry] = {}
    pending = [root.child]
    seen: set[int] = set()
    while pending:
        i = pending.pop()
        if i == _NO_STREAM:
            continue
        if i >= count or i in seen:
            raise _MalformedError
        seen.add(i)
        child = entry(i)
        # Names compare case-insensitively, so a second one could be either.
        if child.name in children:
            raise _MalformedError
        children[child.name] = child
        pending += (child.left, child.right)
    return root, children


def _family_of_entries(entries: dict[str, _DirEntry]) -> Family:
    streams = {name for name, entry in entries.items() if entry.kind == _CFB_STREAM}
    if "ENCRYPTEDPACKAGE" in streams:
        return Family.ENCRYPTED
    families = {family for stream, family in _CFB_STREAM_FAMILIES.items() if stream in streams}
    if len(families) != 1:
        return Family.UNKNOWN
    family = families.pop()
    if family in _CFB_OWN and (entries.keys() & _CFB_FOREIGN) - {_CFB_OWN[family]}:
        return Family.UNKNOWN
    return family
