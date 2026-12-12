"""Local GIM static verification. See scripts/README.md for the v1 contract."""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from uuid import uuid4

sys.dont_write_bytecode = True

from gimcheck.containers import InvalidInput, linked, probe
from gimcheck.evidence import VERSION, check, compare, digest, load_snapshot, write
from gimcheck.scan import scan

ROOT = next(
    p
    for p in Path(__file__).resolve().parents
    if (p / "AGENTS.md").is_file() and (p / "docs/schema").is_dir()
)
STATUS = {"PASS": 0, "DETECTED": 0, "MATCH": 0, "PARTIAL": 2, "MATCH_PARTIAL": 2, "INCOMPARABLE": 3}


def arguments():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    for name, help_text in [
        ("probe", "hash and locate the payload, without decoding its contents"),
        ("scan", "inspect a GIM, bare ZIP/7z or unpacked directory"),
        ("batch", "scan an explicit samples registry and check every source SHA"),
        ("compare", "compare two sealed static snapshots of the same source"),
        ("check", "check a snapshot against independent, source-bound expectations"),
    ]:
        item = commands.add_parser(name, help=help_text)
        item.add_argument("source", type=Path)
        item.add_argument("--out", type=Path, help="fresh directory below repository output/")
        if name in ("probe", "scan"):
            item.add_argument("--expect-sha256", type=digest)
        if name in ("compare", "check"):
            item.add_argument("other", type=Path)
    return parser.parse_args()


def destination(path, base):
    path = path.absolute()
    if ".." in path.parts or not path.is_relative_to(base) or path == base:
        raise InvalidInput("invalid-output-location")
    if any(p.exists() and linked(p) for p in [path, *path.parents] if p.is_relative_to(ROOT)):
        raise InvalidInput("linked-output")
    if path.exists():
        raise InvalidInput("output-already-exists")
    return path


def load(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def run_one(source, work, expected):
    if source.is_dir() and work.is_relative_to(source.resolve()):
        raise InvalidInput("overlapping-input-output")
    result = scan(source, work, expected)
    return {k: v for k, v in result.items() if k != "seal"}


def batch(registry, work):
    data = load(registry)
    entries = data.get("samples") if isinstance(data, dict) else None
    if not isinstance(entries, list) or not entries:
        raise InvalidInput("invalid-registry")
    results = []
    for i, row in enumerate(entries):
        label = f"sample-{i + 1:04d}"
        try:
            expected = digest(row["sourceSha256"])
            path = registry.parent / row["path"]
            result = run_one(path, work / label, expected)
        except (OSError, ValueError, TypeError, KeyError) as exc:
            result = failure(exc)
        results.append(dict(sample=label, **result))
    statuses = {item["status"] for item in results}
    status = "ERROR" if "ERROR" in statuses else "PARTIAL" if "PARTIAL" in statuses else "PASS"
    return dict(version=VERSION, operation="batch", status=status, results=results)


def failure(exc):
    return dict(
        version=VERSION,
        status="ERROR",
        reason=str(exc) if isinstance(exc, InvalidInput) else type(exc).__name__,
    )


def execute(args, work):
    source = args.source
    if args.action == "probe":
        if not source.is_file() or linked(source):
            raise InvalidInput("invalid-file")
        with source.open("rb") as stream:
            identity = probe(stream)
        if args.expect_sha256 and identity["sha256"] != args.expect_sha256:
            raise InvalidInput("source-sha-mismatch")
        return dict(version=VERSION, status="DETECTED", source=identity)
    if args.action == "batch":
        return batch(source, work)
    if args.action == "scan":
        return run_one(source, work, args.expect_sha256)
    before = load_snapshot(source)
    if args.action == "compare":
        return compare(before, load_snapshot(args.other))
    result = check(before, load(args.other))
    write(work / "expectations.private.json", result)
    result.pop("failed", None)
    return result


def main():
    args = arguments()
    run = uuid4().hex
    try:
        out = destination(
            args.out or ROOT / "output" / "sample-verification" / run, ROOT / "output"
        )
        work = destination(ROOT / "tmp" / "gim-sample-verification" / run, ROOT / "tmp")
        if args.source.is_dir() and any(
            d.is_relative_to(args.source.resolve()) for d in (out, work)
        ):
            raise InvalidInput("overlapping-input-output")
        if args.action != "scan":
            work.mkdir(parents=True)
        for key in ("TEMP", "TMP", "TMPDIR"):
            os.environ[key] = str(ROOT / "tmp")
        try:
            result = execute(args, work)
        except (ValueError, OSError, KeyError, TypeError) as error:
            result = failure(error)
        if work.is_dir():
            write(
                work / "request.private.json",
                dict(
                    action=args.action,
                    source=str(args.source.absolute()),
                    other=str(args.other.absolute()) if hasattr(args, "other") else None,
                    expected=getattr(args, "expect_sha256", None),
                    python=sys.version,
                ),
            )
        out.mkdir(parents=True, exist_ok=False)
        write(out / "summary.json", dict(result, run=run))
        report = dict(
            status=result["status"],
            run=run,
            summary=str((out / "summary.json").relative_to(ROOT)),
            private=str(work.relative_to(ROOT)) if work.exists() else None,
        )
        if "reason" in result:
            report["reason"] = result["reason"]
    except (OSError, ValueError) as error:
        report = failure(error)
    print(json.dumps(report))
    return STATUS.get(report["status"], 1)


if __name__ == "__main__":
    sys.exit(main())
