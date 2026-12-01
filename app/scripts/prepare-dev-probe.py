"""Prepare original CBM/DEV/PHM/MOD/STL bytes for the local Android M0 probe.

python app/scripts/prepare-dev-probe.py INPUT.gim OUTPUT.devprobe [--cbm ENTRY]
"""
import argparse
import hashlib
import json
import struct
from io import BytesIO
from pathlib import Path, PurePosixPath

from py7zr import SevenZipFile
from py7zr.io import BytesIOFactory


def prepare(source: Path, output: Path, root: str | None):
    # This carrier is for small M0 inputs. The product source store owns GIM import.
    limit = 32 * 1024 * 1024
    if source.stat().st_size > 256 * 1024 * 1024:
        raise ValueError("Input exceeds the mobile archive quota")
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
        entries = [item for item in archive.list() if not item.is_directory]
        cbms = [entry.filename for entry in entries if entry.filename.lower().endswith(".cbm")]
        if root is None and len(cbms) == 1:
            root = cbms[0]
        if root not in cbms:
            raise ValueError("Select the source CBM occurrence using --cbm")
        selected = [
            entry for entry in entries
            if entry.filename == root or PurePosixPath(entry.filename).suffix.lower()
            in {".dev", ".phm", ".mod", ".stl"}
        ]
        if len(selected) > 100000 or sum(entry.uncompressed for entry in selected) > limit:
            raise ValueError("Select a smaller real input for the M0 probe")
        files = BytesIOFactory(limit=limit)
        archive.extract(targets=[entry.filename for entry in selected], factory=files)
        rows = [[entry.filename, entry.uncompressed] for entry in selected]
        manifest = json.dumps(dict(version=1, rootCbm=root, sourceSha256=digest, entries=rows),
                              ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        output.parent.mkdir(parents=True, exist_ok=True)
        with output.open("wb") as out:
            out.write(struct.pack("<I", len(manifest)))
            out.write(manifest)
            for name, size in rows:
                raw = files.get(name).read()
                if len(raw) != size:
                    raise ValueError(f"Short archive entry: {name}")
                out.write(raw)
    print(f"{output.name}: {len(rows)} original entries; source SHA-256 {digest}; root {root}")


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("source", type=Path)
    cli.add_argument("output", type=Path)
    cli.add_argument("--cbm")
    args = cli.parse_args()
    prepare(args.source, args.output, args.cbm)
