"""Verify only the converter's own frozen files and manifest."""
import hashlib
import json
from pathlib import Path

def snapshot_fingerprint(files):
    ordered = sorted(files, key=lambda row: row['path'])
    payload = json.dumps(ordered, ensure_ascii=False, sort_keys=True, separators=(',', ':'))
    return hashlib.sha256(payload.encode('utf-8')).hexdigest()


def verify_snapshot(root: Path) -> int:
    root = root.resolve()
    manifest = json.loads((root / 'snapshot.json').read_text(encoding='utf-8'))
    for row in manifest['files']:
        file = (root / row['path']).resolve()
        if not file.is_relative_to(root):
            raise ValueError(f"Snapshot path outside tool: {row['path']}")
        # The manifest hashes canonical LF source bytes on every checkout.
        lf_bytes = file.read_bytes().replace(b'\r\n', b'\n')
        if hashlib.sha256(lf_bytes).hexdigest() != row['sha256']:
            raise ValueError(f"Snapshot hash mismatch: {row['path']}")
    paths = [row['path'] for row in manifest['files']]
    actual = {p.relative_to(root).as_posix() for p in (root / 'engine/snapshot').rglob('*') if p.is_file()}
    if len(set(paths)) != len(paths) or set(paths) != actual:
        raise ValueError('Snapshot files differ from manifest')
    if snapshot_fingerprint(manifest['files']) != manifest['snapshotSha256']:
        raise ValueError('Snapshot fingerprint mismatch')
    return len(paths)


if __name__ == '__main__':
    count = verify_snapshot(Path(__file__).resolve().parent)
    print(f'Verified {count} frozen converter files')
