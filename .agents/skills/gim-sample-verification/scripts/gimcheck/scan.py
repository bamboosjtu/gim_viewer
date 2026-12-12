"""Assemble a deterministic scan without loading a host, SDK, or application cache."""

from __future__ import annotations

import hashlib
import io
import re
import tempfile
from collections import Counter
from pathlib import Path
from xml.etree import ElementTree as ET

from .containers import MIB, InvalidInput, open_input
from .evidence import Evidence, encoded, write
from .graph import analyze
from .ifc import inspect_ifc
from .line import text_mod
from .models import stl, xml_model
from .source import Index, fam_rows, parse_document, suffix

TEXT = {".cbm", ".dev", ".phm", ".fam", ".mod", ".gl", ".sch", ".std", ".sld", ".fdr"}
MAX_TEXT = 64 * MIB


def decode(raw):
    for encoding in ("utf-8-sig", "gb18030"):
        try:
            return raw.decode(encoding), encoding
        except UnicodeDecodeError:
            pass
    return None, "unreadable"


def entry_digest(stream, length):
    size = 0
    digest = hashlib.sha256()
    prefix = stream.read(4096)
    digest.update(prefix)
    size += len(prefix)
    for block in iter(lambda: stream.read(MIB), b""):
        size += len(block)
        if size > length:
            raise InvalidInput("source-changed")
        digest.update(block)
    if size != length:
        raise InvalidInput("source-changed")
    stream.seek(0)
    return digest.hexdigest(), prefix


class Scan:
    def __init__(self, inv, ev):
        self.index = Index(inv.files)
        self.ev = ev
        self.docs = {}
        self.models = {}
        self.families = {}
        self.boxes = {}
        self.kinds = Counter()

    def inspect(self, path, stream, size):
        ext = suffix(path)
        if ext == ".ifc":
            self.models[path] = inspect_ifc(path, stream, self.ev)
            return "IFC_STEP"
        if ext == ".stl":
            return stl(path, stream, size, self.ev, self.boxes)
        if ext not in TEXT:
            return "OTHER"
        if size > MAX_TEXT:
            self.ev.issue("text-budget", path, bytes=size)
            return "NOT_SCANNED"
        text, encoding = decode(stream.read())
        self.ev.fact("encoding", path=path, encoding=encoding)
        if text is None or "\x00" in text:
            self.ev.issue("unreadable-text", path)
            return "UNREADABLE"
        if ext in (".cbm", ".phm", ".dev", ".fdr", ".sch"):
            self.docs[path] = parse_document(path, text, self.index, self.ev)
        elif ext == ".fam":
            self.families[path] = fam_rows(path, text, self.ev)
        elif ext in (".mod", ".gl"):
            if not text.strip():
                self.ev.issue("empty-model-file", path)
                return "EMPTY"
            if text.lstrip().startswith("<"):
                return xml_model(path, text, self.ev, self.boxes)
            return text_mod(path, text, self.ev)
        elif ext in (".std", ".sld"):
            try:
                if re.search(r"<!DOCTYPE\b|<!ENTITY\b", text, re.I):
                    raise ET.ParseError("doctype")
                tree = ET.fromstring(text)
                root = tree.tag.split("}")[-1].upper()
                self.ev.fact(
                    "logical",
                    path=path,
                    root=root,
                    gridIds=[c.attrib["gridId"] for c in tree.iter() if "gridId" in c.attrib],
                )
                if root not in ("STD", "SVG"):
                    self.ev.issue("unsupported-logical-root", path)
            except ET.ParseError:
                self.ev.issue("unparsed-logical-xml", path)
        return ext[1:].upper()

    def entries(self, inv, reader):
        checksum = hashlib.sha256()
        for ext in sorted(TEXT | {".ifc", ".stl"}):
            self.ev.metrics["files." + ext[1:]] = 0
        for name in ("phmMatrices", "phmNonIdentity", "nestedPhmEdges", "nodes.PARTINDEX"):
            self.ev.metrics[name] = 0
        for path in sorted(inv.files):
            size = inv.files[path][1]
            with reader(path) as stream:
                if size <= MIB:
                    data = stream.read(size + 1)
                    if len(data) != size:
                        raise InvalidInput("source-changed")
                    prefix = data[:4096]
                    digest = hashlib.sha256(data).hexdigest()
                    kind = self.inspect(path, io.BytesIO(data), size)
                else:
                    digest, prefix = entry_digest(stream, size)
                    kind = self.inspect(path, stream, size)
                checksum.update(encoded([path, size, digest]) + b"\n")
            self.ev.fact(
                "file",
                path=path,
                size=size,
                sha256=digest,
                kind=kind,
                textHint="empty"
                if not size
                else ("binary" if b"\x00" in prefix else "possible-text"),
            )
            self.kinds[kind] += 1
            ext = suffix(path)
            if ext in TEXT | {".ifc", ".stl"}:
                self.ev.metrics["files." + ext[1:]] += 1
        self.ev.metrics["files"] = len(inv.files)
        self.ev.metrics["unpackedBytes"] = inv.total
        for key, value in sorted(self.kinds.items()):
            self.ev.metrics["kind." + key] = value
        return checksum.hexdigest()


def scan(path: Path, private: Path, expected=None):
    if not path.exists():
        raise InvalidInput("source-not-found")
    private.mkdir(parents=True, exist_ok=False)
    with tempfile.TemporaryDirectory(dir=private) as scratch:
        with open_input(path, Path(scratch), expected) as (source, inventory, reader):
            if not inventory.files:
                raise InvalidInput("empty-input")
            with (private / "facts.jsonl").open("xb") as stream:
                ev = Evidence(stream)
                analysis = Scan(inventory, ev)
                manifest_hash = analysis.entries(inventory, reader)
                if source["kind"] == "directory":
                    source["sha256"] = manifest_hash
                    if expected and expected != manifest_hash:
                        raise InvalidInput("source-sha-mismatch")
                project = analyze(
                    analysis.docs,
                    inventory.files,
                    analysis.models,
                    analysis.families,
                    source,
                    ev,
                    analysis.boxes,
                )
                snapshot = ev.snapshot(source, project)
    snapshot["inventorySha256"] = manifest_hash
    snapshot["seal"] = hashlib.sha256(encoded(snapshot)).hexdigest()
    write(private / "snapshot.json", snapshot)
    return snapshot
