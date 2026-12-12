"""Opt-in local cross-check against the independent sample ledger. Never run on CI."""

import argparse
import json
import os
import subprocess
import sys
from pathlib import Path

SKILL = Path(__file__).resolve().parents[2]
ROOT = next(p for p in SKILL.parents if (p / "AGENTS.md").is_file())


def samples():
    for registry in (ROOT / "benchmarks/l1").glob("*.json"):
        data = json.loads(registry.read_text(encoding="utf-8-sig"))
        for row in data["samples"]:
            path = registry.parent / row["path"]
            yield path.stem, (path, row["sourceSha256"].lower())


def ledger(sample):
    """Use the existing table values. Keep sample-specific counts out of the verifier."""
    md = (ROOT / "docs/schema/sample-corpus.md").read_text(encoding="utf-8-sig")
    tables = {}
    for line in md.splitlines():
        if line.startswith("| ID |"):
            title = line.split("|")[2].strip()
        if line.startswith("| " + sample + " |"):
            tables[title] = [c.strip(" \u0060").replace(",", "") for c in line.split("|")[2:-1]]
    identity = tables["源包"]
    expected = {
        "bytes": int(identity[1]),
        "sha256": identity[2].lower(),
        "magic": identity[3],
        "offset": int(identity[4]),
    }
    content = tables["文件总数"]
    metrics = dict(files=int(content[0]), unpackedBytes=int(content[1]))
    for key, value in zip(
        ("cbm", "fam", "dev", "phm", "mod", "stl", "ifc", "gl"), content[2:10], strict=True
    ):
        metrics["files." + key] = int(value)
    if sample.startswith("line"):
        keys = ("nodes.F2SYSTEM", "nodes.F3SYSTEM", "groups.TOWER", "groups.WIRE", "groups.CROSS")
        row = tables["F2"]
    else:
        keys = ("nestedPhmEdges", "phmMatrices", "phmNonIdentity", "nodes.PARTINDEX")
        row = tables["IFC 物理位置"][2:]
    metrics.update({key: int(row[i]) for i, key in enumerate(keys)})
    return expected, metrics


def verify(sample, source):
    path, sha = source
    expected, metrics = ledger(sample)
    if not path.is_file() or expected["sha256"] != sha:
        raise ValueError("sample missing or registry disagrees with the ledger")
    child = subprocess.run(
        [
            sys.executable,
            "-B",
            str(SKILL / "scripts/verify.py"),
            "scan",
            str(path),
            "--expect-sha256",
            sha,
        ],
        cwd=ROOT,
        capture_output=True,
    )
    receipt = json.loads(child.stdout)
    if child.returncode not in (0, 2) or receipt.get("status") not in ("PASS", "PARTIAL"):
        raise ValueError(receipt.get("reason", "scan failed"))
    summary = json.loads((ROOT / receipt["summary"]).read_text(encoding="utf-8"))
    wrong = {
        k: [v, summary["source"].get(k)]
        for k, v in expected.items()
        if summary["source"].get(k) != v
    }
    for key, value in metrics.items():
        if summary["metrics"].get(key) != value:
            wrong[key] = [value, summary["metrics"].get(key)]
    print(
        json.dumps(
            dict(
                sample=sample,
                run=receipt["run"],
                verified=len(expected) + len(metrics),
                status=summary["status"],
                gaps=summary["gaps"],
                differences=wrong,
            )
        ),
        flush=True,
    )
    return not wrong


if __name__ == "__main__":
    if os.environ.get("CI"):
        sys.exit("Registered archive checks are local only.")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("samples", nargs="+", choices=sorted(dict(samples())))
    args = parser.parse_args()
    registry = dict(samples())
    failed = False
    for name in args.samples:
        try:
            if not verify(name, registry[name]):
                failed = True
        except (KeyError, ValueError, OSError) as exc:
            print(json.dumps({"sample": name, "error": type(exc).__name__}))
            failed = True
    sys.exit(int(failed))
