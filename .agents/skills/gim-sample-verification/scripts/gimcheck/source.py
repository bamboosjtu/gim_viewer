"""Lossless physical rows, independent slot binding and archive-wide lookup."""

from __future__ import annotations

import math
import posixpath
import re
from collections import defaultdict
from dataclasses import dataclass, field

IDENTITY = (1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)
EMPTY = {"", "-", "/", "null"}
MAX_SLOTS = 100_000
FIELD = re.compile(
    r"^(SUBSYSTEM|SECTION|STRAINSECTION|GROUP|TOWER|BASE|SUBDEVICE|"
    r"SUBLOGICALMODEL|SOLIDMODEL|SOLIDS|IFC|BASEFAMILY|STRING|SCH)(\d+)(\.STRING)?$"
)
COUNTS = {
    "SUBSYSTEMS": "SUBSYSTEM",
    "SECTIONS": "SECTION",
    "STRAINSECTIONS": "STRAINSECTION",
    "GROUPS": "GROUP",
    "TOWERS": "TOWER",
    "BASES": "BASE",
    "STRINGS": "STRING",
    "SUBDEVICES": "SUBDEVICE",
    "SUBLOGICALMODELS": "SUBLOGICALMODEL",
    "SOLIDMODELS": "SOLIDMODEL",
    "SOLIDS": "SOLIDS",
    "IFC": "IFC",
    "BASEFAMILIES": "BASEFAMILY",
    "SCH": "SCH",
}
SINGLE = {
    "OBJECTMODELPOINTER",
    "BASEFAMILY",
    "BASEFAMILYPOINTER",
    "IFCFILE",
    "SCH",
    "SUBSYSTEM",
    "BACKSTRING",
    "FRONTSTRING",
}


def suffix(path):
    return posixpath.splitext(path)[1].lower()


def present(value):
    return value.strip().casefold() not in EMPTY


class Index:
    def __init__(self, paths):
        self.exact = {}
        self.bases = defaultdict(list)
        for path in sorted(paths):
            key = path.casefold()
            self.exact[key] = path
            self.bases[posixpath.basename(key)].append(path)

    def candidates(self, owner, value):
        ref = re.sub(r"(?i)\.ifc\$$", ".ifc", value.strip().replace("\\", "/")).casefold()
        for key in (posixpath.join(posixpath.dirname(owner.casefold()), ref), ref):
            match = self.exact.get(posixpath.normpath(key).lstrip("/"))
            if match:
                return [match]
        return self.bases.get(posixpath.basename(ref), [])


def numbers(text, size):
    try:
        values = tuple(float(s) for s in text.split(","))
    except ValueError:
        return None
    return values if len(values) == size and all(map(math.isfinite, values)) else None


def matrix(text):
    m = numbers(text, 16)
    if not m or any(abs(m[i] - IDENTITY[i]) > 1e-9 for i in (3, 7, 11, 15)):
        return None
    lengths = [math.hypot(*m[i : i + 3]) for i in (0, 4, 8)]
    if not all(lengths):
        return None
    a, b, c, d, e, f, g, h, i = [
        m[4 * col + row] / lengths[col] for col in range(3) for row in range(3)
    ]
    if abs(a * (e * i - f * h) - d * (b * i - c * h) + g * (b * f - c * e)) <= 1e-12:
        return None
    return m


def product(a, b):
    if a == IDENTITY:
        return b
    if b == IDENTITY:
        return a
    return tuple(
        sum(a[r + 4 * k] * b[c * 4 + k] for k in range(4)) for c in range(4) for r in range(4)
    )


def rgba(values):
    if values and all(v.is_integer() and 0 <= v <= 255 for v in values):
        return tuple(map(int, values))


def color(value, maximum):
    if value is None:
        return None
    scale = 255 if maximum > 100 else 100
    return {"rgba": value, "scale": scale, "opacity": value[3] / scale if value[3] else 1}


@dataclass(slots=True)
class Edge:
    key: str
    line: int
    target: str
    transform: tuple = IDENTITY
    paint: dict | None = None


@dataclass(slots=True)
class Document:
    path: str
    values: dict = field(default_factory=dict)
    edges: list[Edge] = field(default_factory=list)
    transform: tuple = IDENTITY
    unresolved_child: bool = False

    def get(self, key):
        return self.values.get(key, "")

    @property
    def entity(self):
        return self.get("ENTITYNAME").upper()


def fam_rows(path, text, evidence):
    section = ""
    keys = set()
    for number, line in enumerate(text.splitlines(), 1):
        raw = line.strip()
        if not raw:
            continue
        segments = raw.split("=")
        if len(segments) == 1:
            section = raw
        names = [k.strip() for k in segments[:-1] if present(k)]
        if len(segments) > 1 and not names:
            evidence.issue("malformed-fam", path, line=number)
        line_key = segments[1].strip() if len(segments) >= 3 else segments[0].strip()
        line_value = "=".join(segments[2:] if len(segments) >= 3 else segments[1:])
        evidence.fact(
            "family",
            path=path,
            line=number,
            raw=line,
            segments=segments,
            section=section,
            label=names[0] if names else None,
            rawKey=names[-1] if names else None,
            rawValue=segments[-1] if names else None,
            lineKey=line_key or segments[0].strip(),
            lineValue=line_value,
        )
        # In a line FAM, segments after the internal key are part of the value.
        keys.update(k.strip().upper() for k in segments[: min(2, len(segments) - 1)] if present(k))
        evidence.metrics["familyRows"] += 1
    return keys


def fields(path, text, ev):
    """A matrix belongs to the most recent solid/sub block, even with two leading NUM rows."""
    grouped = defaultdict(list)
    block = ""
    for n, line in enumerate(text.splitlines(), 1):
        if not line.strip():
            continue
        key, sep, raw = line.partition("=")
        k = key.strip().upper()
        if re.fullmatch(r"BASE\d+\.BASE", k):
            k = k[:-5]
        if not sep or not k:
            ev.issue("malformed-field", path, line=n, raw=line)
            continue
        slot = FIELD.fullmatch(k) or re.fullmatch(r"(COLOR|TRANSFORMMATRIX)(\d+)", k)
        if slot:
            if len(slot[2]) > 9:
                ev.issue("out-of-range-slot", path, key=k, line=n)
                continue
            k = k[: slot.start(2)] + str(int(slot[2])) + k[slot.end(2) :]
        if suffix(path) == ".phm" and re.fullmatch(r"TRANSFORMMATRIX\d+", k):
            ev.metrics["phmMatrices"] += 1
            mat = matrix(raw.strip())
            if mat and any(abs(a - b) > 1e-8 for a, b in zip(mat, IDENTITY)):
                ev.metrics["phmNonIdentity"] += 1
        if suffix(path) in (".dev", ".phm"):
            group = re.fullmatch(r"(SOLIDMODELS?|SUBDEVICES?|SOLIDS)(?:\.NUM|\d+)", k)
            if group:
                block = COUNTS.get(group[1], group[1])
        scope = block if re.fullmatch(r"(?:COLOR|TRANSFORMMATRIX)\d+", k) else ""
        grouped[scope, k].append((n, raw.strip()))
        ev.fact("field", path=path, line=n, block=scope, key=k, raw=line)
    return grouped


def placement(path, key, values, ev):
    if not values:
        return IDENTITY
    m = matrix(values[0][1]) if len({v for _, v in values}) == 1 else None
    if m is None:
        ev.issue("invalid-matrix", path, key=key, rows=values)
    return m or IDENTITY


def slots(grouped, doc, ev):
    counts = {}
    for (block, key), rows in grouped.items():
        if block:
            continue
        distinct = {v for _, v in rows}
        if len(distinct) > 1:
            if key != "SUBSYSTEM":
                ev.issue("conflicting-field", doc.path, key=key, rows=rows)
            if key.endswith(".NUM") and key[:-4] in COUNTS:
                counts[COUNTS[key[:-4]]] = None
            continue
        value = rows[0][1]
        doc.values[key] = value
        if key.endswith(".NUM") and key[:-4] in COUNTS:
            if not re.fullmatch(r"[0-9]{1,9}", value) or int(value) > MAX_SLOTS:
                ev.issue("invalid-count", doc.path, key=key, value=value)
                counts[COUNTS[key[:-4]]] = None
            else:
                counts[COUNTS[key[:-4]]] = int(value)
    return counts


def references(key):
    if key in SINGLE:
        return key, None
    if re.fullmatch(r"(POINT\d+\.STRING|FILE\d+\.DEV\d+)", key):
        return key, None
    match = FIELD.fullmatch(key)
    if match and len(match[2]) <= 9 and (not match[3] or match[1] == "STRING"):
        return match[1], int(match[2])
    return None, None


def paint_slots(grouped, path, ev):
    paints = {}
    for (group, key), rows in grouped.items():
        if not re.fullmatch(r"COLOR\d+", key):
            continue
        choices = {v for _, v in rows if present(v)}
        if not choices:
            continue
        value = rgba(numbers(rows[0][1], 4)) if len(set(v for _, v in rows)) == 1 else None
        if not value:
            rgb = numbers(rows[0][1], 3) if len(choices) == 1 else None
            if rgb and rgba(rgb):
                ev.issue("color-without-alpha", path, key=key, rows=rows)
            else:
                ev.issue("invalid-color", path, key=key, rows=rows)
        else:
            paints[group, key] = value
    maximum = max((v[3] for v in paints.values()), default=0)
    return {k: color(v, maximum) for k, v in paints.items()}


def resolve_edge(doc, key, value, number, index, ev, transform, paint):
    hits = index.candidates(doc.path, value)
    fields = dict(
        path=doc.path,
        key=key,
        line=number,
        value=value,
        candidates=hits,
        matrix=transform,
        paint=paint,
    )
    ev.fact("reference", **fields)
    ev.metrics["referenceEdges"] += 1
    if len(hits) != 1:
        if key.startswith("SUBDEVICE") or suffix(value) == ".dev":
            doc.unresolved_child = True
        ev.issue("ambiguous-reference" if hits else "missing-reference", **fields)
        return
    doc.edges.append(Edge(key, number, hits[0], transform, paint))
    if suffix(doc.path) == suffix(hits[0]) == ".phm":
        ev.metrics["nestedPhmEdges"] += 1
    ev.metrics["resolvedEdges"] += 1


def parse_document(path, text, index, ev):
    doc = Document(path)
    grouped = fields(path, text, ev)
    counts = slots(grouped, doc, ev)
    used = defaultdict(set)
    paints = paint_slots(grouped, path, ev)
    doc.transform = placement(path, "TRANSFORMMATRIX", grouped.get(("", "TRANSFORMMATRIX")), ev)
    for (block, key), rows in grouped.items():
        family, slot = references(key)
        if block or not family:
            continue
        if slot is not None:
            used[family].add(slot)
            if len(rows) > 1 and key in doc.values:
                ev.issue("duplicate-slot", path, key=key, rows=rows, note=True)
            if family in ("SOLIDS", "SOLIDMODEL", "SUBDEVICE") and suffix(path) in (".dev", ".phm"):
                if not any(present(v) for _, v in rows):
                    ev.issue("empty-assembly-slot", path, key=key)
                    doc.unresolved_child |= family == "SUBDEVICE"
                if family not in counts:
                    ev.issue("undeclared-block", path, key=key)
            if slot >= MAX_SLOTS or (
                family in counts and (counts[family] is None or slot >= counts[family])
            ):
                ev.issue("out-of-range-slot", path, key=key, slot=slot)
                continue
        if key != "SUBSYSTEM" and key not in doc.values:
            if family in ("SUBDEVICE", "SOLIDMODEL"):
                doc.unresolved_child = True
            continue
        transform, paint = IDENTITY, None
        if slot is not None and suffix(path) in (".dev", ".phm"):
            name = f"TRANSFORMMATRIX{slot}"
            transform = placement(path, key, grouped.get((family, name)), ev)
            paint = paints.get((family, f"COLOR{slot}"))
        for n, value in rows if key == "SUBSYSTEM" else rows[:1]:
            if present(value):
                resolve_edge(doc, key, value, n, index, ev, transform, paint)
    for family, count in counts.items():
        actual = len(used[family])
        ev.fact("declaration", path=path, group=family, declared=count, slots=sorted(used[family]))
        if count is not None and actual != count:
            if family == "SUBDEVICE":
                doc.unresolved_child = True
            ev.issue("count-mismatch", path, group=family, declared=count, actual=actual)
    return doc
