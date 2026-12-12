"""Deterministic facts, private forensic detail and anonymous comparisons."""

from __future__ import annotations

import json
import re
from collections import Counter, defaultdict
from hashlib import sha256
from pathlib import Path

from .containers import InvalidInput

VERSION = "gim-static-v1"
POLICY = "source-evidence-v1"
MAX_RECORDS = 3_000_000


def encoded(value):
    return json.dumps(
        value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False
    ).encode("utf-8")


def write(path, value):
    with path.open("x", encoding="utf-8", newline="\n") as stream:
        json.dump(value, stream, ensure_ascii=False, indent=2, sort_keys=True, allow_nan=False)
        stream.write("\n")


class Ledger:
    def __init__(self):
        self.counts = Counter()
        self.hashes = defaultdict(sha256)
        self.full = sha256()
        self.total = 0

    def add(self, domain, line):
        self.total += 1
        if self.total > MAX_RECORDS:
            raise InvalidInput("evidence-limit")
        self.counts[domain] += 1
        self.hashes[domain].update(line)
        self.full.update(line)

    def result(self):
        return {
            k: {"rows": self.counts[k], "sha256": v.hexdigest()} for k, v in self.hashes.items()
        }


class Evidence:
    def __init__(self, stream):
        self.stream = stream
        self.ledger = Ledger()
        self.metrics = Counter()
        self.gaps = Counter()
        self.notes = Counter()

    def fact(self, domain, **fields):
        line = encoded({"domain": domain, **fields}) + b"\n"
        self.ledger.add(domain, line)
        self.stream.write(line)

    def issue(self, code, path, *, note=False, **details):
        (self.notes if note else self.gaps)[code] += 1
        self.fact("issue", code=code, path=path, note=note, **details)

    def snapshot(self, identity, project):
        return {
            "version": VERSION,
            "policy": POLICY,
            "project": project,
            "source": identity,
            "status": "PARTIAL" if self.gaps else "PASS",
            "metrics": dict(self.metrics),
            "gaps": dict(self.gaps),
            "notes": dict(self.notes),
            "domains": self.ledger.result(),
            "factsSha256": self.ledger.full.hexdigest(),
        }


def load_snapshot(path: Path):
    if path.is_dir():
        path = path / "snapshot.json"
    manifest = json.loads(path.read_text(encoding="utf-8-sig"))
    if (
        not isinstance(manifest, dict)
        or manifest.get("version") != VERSION
        or manifest.get("policy") != POLICY
    ):
        raise InvalidInput("unsupported-snapshot")
    expected = manifest.pop("seal", None)
    if expected != sha256(encoded(manifest)).hexdigest():
        raise InvalidInput("snapshot-damaged")
    ledger = Ledger()
    with (path.parent / "facts.jsonl").open("rb") as stream:
        for line in stream:
            ledger.add(json.loads(line)["domain"], line)
    if ledger.full.hexdigest() != manifest["factsSha256"] or ledger.result() != manifest["domains"]:
        raise InvalidInput("facts-damaged")
    return manifest


def compare(before, after):
    result = {"version": VERSION, "policy": POLICY, "operation": "compare"}
    if before["source"] != after["source"] or before["policy"] != after["policy"]:
        return dict(result, status="INCOMPARABLE", reason="source-or-policy-mismatch")
    changes = {}
    for key in ("metrics", "gaps", "notes", "domains"):
        left, right = before[key], after[key]
        changes[key] = {
            k: [left.get(k), right.get(k)]
            for k in sorted(left.keys() | right.keys())
            if left.get(k) != right.get(k)
        }
    if before["project"] != after["project"]:
        changes["project"] = [before["project"], after["project"]]
    if any(changes.values()) or before["status"] != after["status"]:
        status = "DIFFERENT"
    elif before["status"] != "PASS":
        status = "MATCH_PARTIAL"
    else:
        status = "MATCH"
    return dict(
        result,
        status=status,
        source=before["source"],
        changes=changes,
        before=before["status"],
        after=after["status"],
        knownGaps=before["gaps"],
    )


def digest(value):
    if not isinstance(value, str) or not re.fullmatch(r"[0-9a-fA-F]{64}", value):
        raise InvalidInput("invalid-sha256")
    return value.lower()


def checked_domain(value):
    if (
        not isinstance(value, dict)
        or set(value) != {"rows", "sha256"}
        or type(value["rows"]) is not int
        or value["rows"] < 0
    ):
        raise InvalidInput("invalid-domain")
    return dict(rows=value["rows"], sha256=digest(value["sha256"]))


def check(snapshot, expected):
    """Compare a separately maintained oracle. Required values are exact, including missing keys."""
    allowed = {"version", "source", "status", "project", "metrics", "gaps", "domains"}
    if (
        not isinstance(expected, dict)
        or set(expected) - allowed
        or expected.get("version") != VERSION
        or not isinstance(expected.get("source"), dict)
        or not isinstance(expected.get("gaps"), dict)
        or expected.get("status") not in ("PASS", "PARTIAL")
        or not all(isinstance(expected.get(k, {}), dict) for k in ("domains", "metrics"))
        or not (expected.get("metrics") or expected.get("domains"))
    ):
        raise InvalidInput("invalid-expectations")
    if any(
        type(v) is not int or v < 0
        for k in ("metrics", "gaps")
        for v in expected.get(k, {}).values()
    ):
        raise InvalidInput("invalid-count")
    result = {"version": VERSION, "operation": "check"}
    source = expected["source"]
    if (
        source.get("kind") != snapshot["source"]["kind"]
        or not source.get("sha256")
        or digest(source["sha256"]) != snapshot["source"]["sha256"]
    ):
        return dict(result, status="INCOMPARABLE", reason="source-mismatch")
    differences = []
    for key, value in source.items():
        if key not in ("kind", "sha256") and (
            key not in snapshot["source"] or encoded(value) != encoded(snapshot["source"][key])
        ):
            differences.append("source." + key)
    for key in ("project", "gaps", "status"):
        if key in expected and expected[key] != snapshot[key]:
            differences.append(key)
    for key in ("domains", "metrics"):
        for field, value in expected.get(key, {}).items():
            if key == "domains":
                value = checked_domain(value)
            if field not in snapshot[key] or snapshot[key][field] != value:
                differences.append(key + "." + field)
    status = (
        "DIFFERENT"
        if differences
        else ("MATCH" if snapshot["status"] == "PASS" else "MATCH_PARTIAL")
    )
    return dict(result, status=status, checksFailed=len(differences), failed=differences)
