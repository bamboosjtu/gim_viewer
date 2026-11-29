"""Prepare text fixtures for the Android preview and local tests."""
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path

from py7zr import SevenZipFile
from py7zr.io import BytesIOFactory


def prepare(source, output):
    data = source.read_bytes()
    offset = data.find(b"7z\xbc\xaf\x27\x1c", 0, 1024 * 1024)
    if not data.startswith(b"GIMPKGT") or offset < 1:
        raise ValueError(f"Expected a 7z line GIM: {source.name}")

    factory = BytesIOFactory(64 * 1024 * 1024)
    with SevenZipFile(BytesIO(data[offset:])) as archive:
        names = archive.getnames()
        targets = [n for n in names if Path(n).suffix.lower() in {".cbm", ".fam", ".dev", ".phm", ".mod"}]
        archive.extract(targets=targets, factory=factory)
    files = [{"path": n, "text": factory.get(n).read().decode("utf-8-sig")} for n in targets]
    digest = sha256(data).hexdigest()
    identity = {"id": source.stem, "name": source.stem, "sha256": digest, "size": len(data)}
    (output / (source.stem + ".json")).write_text(
        json.dumps({"identity": identity, "files": files}, ensure_ascii=False), encoding="utf-8"
    )
    print(source.stem, len(names), len(files), digest, flush=True)


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[2]
    output = root / "output/mobile-samples"
    output.mkdir(parents=True, exist_ok=True)
    for i in range(1, 7):
        name = f"line{i:02}.gim"
        source = root / "demo/lines" / name
        prepare(source if source.is_file() else root / "demo" / name, output)
