"""Extract an original IFC entry from a local 7z-based GIM for the Android M0 probe.

Usage: python app/scripts/prepare-ifc-probe.py INPUT.gim ENTRY OUTPUT.ifc
The adjacent JSON receipt maps the Android file-picker name to its source package and entry.
"""
import argparse
import hashlib
import json
from io import BytesIO
from pathlib import Path

from py7zr import SevenZipFile
from py7zr.io import BytesIOFactory


def prepare(source: Path, entry: str, output: Path):
    if source.stat().st_size > 256 * 1024 * 1024:
        raise ValueError("Input exceeds the mobile archive quota")
    if output.suffix.lower() != ".ifc" or not entry.lower().endswith(".ifc"):
        raise ValueError("Select an IFC entry and an .ifc output")
    with source.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
        stream.seek(0)
        head = stream.read(1024 * 1024)
        start = head.find(b"7z\xbc\xaf\x27\x1c")
        if start < 0 or (start and not head.startswith(b"GIMPKGS")):
            raise ValueError("Expected a station-family or bare 7z source")
        stream.seek(start)
        payload = BytesIO(stream.read())
    with SevenZipFile(payload) as archive:
        matches = [row for row in archive.list() if row.filename.replace("\\", "/") == entry]
        if len(matches) != 1 or matches[0].is_directory:
            raise ValueError("IFC entry is missing or ambiguous")
        row = matches[0]
        if not 0 < row.uncompressed <= 64 * 1024 * 1024:
            raise ValueError("IFC entry exceeds the mobile file quota or is empty")
        buffers = BytesIOFactory(limit=row.uncompressed)
        archive.extract(targets=[row.filename], factory=buffers)
        data = buffers.get(row.filename).read()
    if len(data) != row.uncompressed:
        raise ValueError("IFC entry length differs from archive metadata")
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_bytes(data)
    receipt = dict(projectSha256=digest, entry=entry, entrySha256=hashlib.sha256(data).hexdigest(), bytes=len(data))
    output.with_suffix(".source.json").write_text(json.dumps(receipt, ensure_ascii=False, indent=2), encoding="utf-8")
    print(output, digest, receipt["entrySha256"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("entry")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    prepare(args.source, args.entry, args.output)
