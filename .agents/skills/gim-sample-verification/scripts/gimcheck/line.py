"""Line MOD grammar and topology based only on explicit source references."""

import re
from collections import Counter, defaultdict

from .source import numbers, suffix


def declared(value, actual, key, path, ev):
    if not re.fullmatch(r"\d{1,9}", value) or int(value) != actual:
        ev.issue("line-count-mismatch", path, key=key, declared=value, actual=actual)


def point_line(rows, kv, path, ev):
    ids = Counter()
    segments = []
    for n, key, value in rows:
        parts = [part.strip() for part in value.split(",")]
        if re.fullmatch(r"POINT\d+", key):
            if len(parts) != 5 or not parts[0] or not numbers(",".join(parts[1:4]), 3):
                ev.issue("invalid-corridor-point", path, line=n)
                continue
            ids[parts[0]] += 1
            ev.fact(
                "corridorPoint", path=path, line=n, point=parts[0], blh=parts[1:4], type=parts[4]
            )
        if re.fullmatch(r"LINE\d+", key):
            segments.append((n, parts))
    for n, endpoints in segments:
        if len(endpoints) != 2 or any(ids[i] != 1 for i in endpoints):
            ev.issue("unresolved-corridor-end", path, line=n)
    declared(kv["POINTNUM"], sum(ids.values()), "POINTNUM", path, ev)
    declared(kv["LINENUM"], len(segments), "LINENUM", path, ev)
    ev.fact("corridor", path=path, code=kv["CODE"], points=sum(ids.values()), lines=segments)
    ev.metrics["corridorPoints"] += sum(ids.values())


def hnum(lines, path, ev):
    scope = "header"
    points = Counter()
    local = Counter()
    rods = []
    counts = Counter()
    for n, line in lines:
        cells = [x.strip() for x in line.split(",")]
        key = cells[0].upper()
        if re.fullmatch(r"(?:BODY|LEG|SUBLEG)\d+", key):
            scope = f"{key}@{n}"
            counts[re.sub(r"\d+$", "", key)] += 1
        elif key == "P" and len(cells) == 5 and numbers(",".join(cells[2:]), 3):
            points[cells[1]] += 1
            local[scope, cells[1]] += 1
            counts["P"] += 1
        elif key == "R" and len(cells) >= 3:
            rods.append((n, scope, cells[1:3]))
            counts["R"] += 1
            if len(cells) not in (5, 11):
                ev.issue("unknown-rod", path, line=n)
        elif key == "G" and len(cells) == 6 and numbers(",".join(cells[3:]), 3):
            counts["G"] += 1
        elif key in ("H", "HNUM") or re.fullmatch(r"H(BODY|LEG|SUBLEG)\d+", key):
            counts[re.sub(r"\d+$", "", key)] += 1
        else:
            ev.issue("unknown-hnum-row", path, line=n)
        ev.fact("towerRecord", path=path, line=n, scope=scope, cells=cells)
    file_scope = all(count == 1 for count in points.values())
    for n, scope, ends in rods:
        if any((points[i] if file_scope else local[scope, i]) != 1 for i in ends):
            ev.issue("unresolved-rod-end", path, line=n, scope=scope)
    ev.metrics["towerPoints"] += counts["P"]
    ev.metrics["towerRods"] += counts["R"]
    ev.metrics["attachmentPoints"] += counts["G"]
    ev.fact("hnum", path=path, counts=counts, pointIds=len(points), fileScope=file_scope)


def text_mod(path, text, ev):
    lines = [(n, line.strip()) for n, line in enumerate(text.splitlines(), 1) if line.strip()]
    rows = []
    for n, line in lines:
        key, eq, value = line.partition("=")
        if eq and re.fullmatch(r"[a-zA-Z0-9_.-]+", key.strip()):
            rows.append((n, key.strip().upper(), value.strip()))
    kv = {k: v for _, k, v in rows}
    if {"CODE", "POINTNUM", "LINENUM"} <= kv.keys():
        point_line(rows, kv, path, ev)
        family = "TEXT_POINT_LINE"
    elif any(re.match(r"^HNUM\s*,", s, re.I) for _, s in lines):
        hnum(lines, path, ev)
        return "TEXT_HNUM_COMMA_RECORD"
    elif any(s.upper() == "BOLT" for _, s in lines):
        bolts = [(n, v.split(";")) for n, k, v in rows if re.fullmatch(r"BOLT\d+", k)]
        declared(kv.get("BOLTNUM", ""), len(bolts), "BOLTNUM", path, ev)
        ev.fact("bolts", path=path, records=bolts)
        family = "TEXT_SECTION_KV_RECORD"
    elif rows:
        family = "TEXT_KEY_VALUE"
        signature = "unknown"
        if {"TYPE", "H1", "D"} <= kv.keys():
            signature = "tower"
        elif {"TYPE", "SECTIONALAREA", "OUTSIDEDIAMETER", "WIREWEIGHT"} <= kv.keys():
            signature = "wire"
        ev.fact("lineParameters", path=path, signature=signature, keys=list(kv))
        if signature == "unknown":
            ev.issue("unknown-parameter-family", path)
    else:
        ev.issue("unknown-mod-text", path)
        family = "TEXT_UNKNOWN"
    for n, line in lines:
        ev.fact("lineRecord", path=path, line=n, raw=line)
    return family


def crossing(keys):
    labels = []
    for kind, signature in {
        "power": {"VOLTAGE", "电压等级"},
        "house": {"ROOFTYPE", "HOUSETYPE", "HOUSEAREA", "房屋高度"},
        "trees": {"TREETYPE", "DENSITY", "树高"},
        "road": {"公路等级", "公路名称", "车道数", "路宽"},
        "rail": {"铁路等级", "铁路名称", "接触网高", "路基宽"},
        "river": {"WATERLEVEL", "BOART", "洪水位"},
    }.items():
        if keys & signature:
            labels.append(kind)
    if not labels and {"GRADE", "NAME", "WIDE"} <= keys:
        labels.append("road")
    if keys == {"等级", "权属", "GRADE", "OWNERSHIP"}:
        labels.append("underground-communication")
    return labels


def inspect_groups(docs, reachable, families, ev):
    attachments = defaultdict(set)
    groups = []
    for path in sorted(reachable):
        doc = docs.get(path)
        if not doc or suffix(path) != ".cbm":
            continue
        kind = doc.get("GROUPTYPE").upper()
        if kind in ("TOWER", "WIRE", "CROSS"):
            ev.metrics["groups." + kind] += 1
        if kind == "TOWER":
            for edge in doc.edges:
                if re.fullmatch(r"STRING\d+\.STRING", edge.key):
                    attachments[edge.target].add(path)
        if kind == "WIRE":
            groups.append(doc)
        if doc.entity == "CROSS":
            labels = set()
            for edge in doc.edges:
                if edge.target in families:
                    labels.update(crossing(families[edge.target]))
            ev.fact("crossing", path=path, candidates=sorted(labels))
            if len(labels) != 1:
                ev.issue("unresolved-crossing", path)
        if doc.entity in ("WIRE", "CROSS"):
            ev.metrics["wireNodes" if doc.entity == "WIRE" else "crossNodes"] += 1
        if kind or doc.entity in ("WIRE", "CROSS"):
            ev.fact(
                "lineObject",
                path=path,
                entity=doc.entity,
                group=kind,
                fields={
                    k: v
                    for k, v in doc.values.items()
                    if k in ("BLHA", "MODLEG", "SPLIT", "KVALUE", "WIRETYPE", "ISJUMPER")
                    or k.startswith(("STRING", "POINT"))
                },
            )
    pairs = set()
    for group in groups:
        ends = []
        wires = [
            docs[e.target]
            for e in group.edges
            if e.target in docs and docs[e.target].entity == "WIRE"
        ]
        for i, key in enumerate(("BACKSTRING", "FRONTSTRING")):
            towers = set()
            for edge in group.edges:
                if edge.key == key:
                    towers.update(attachments[edge.target])
            for doc in [group, *wires]:
                for edge in doc.edges:
                    if edge.key == f"POINT{i}.STRING":
                        towers.update(attachments[edge.target])
            ends.append(sorted(towers))
        if not all(len(end) == 1 for end in ends):
            role = "unresolved"
            ev.issue("unresolved-wire-end", group.path)
        elif ends[0] == ends[1]:
            role = "same-tower"
            ev.metrics["sameTowerGroups"] += 1
        elif group.get("ISJUMPER").upper() in ("1", "TRUE", "YES"):
            role = "conflict"
            ev.issue("jumper-conflict", group.path)
        else:
            role = "between-towers"
            pairs.add(tuple(sorted([ends[0][0], ends[1][0]])))
        ev.fact("wireGroup", path=group.path, role=role, towers=ends)
    ev.metrics["distinctTowerPairs"] = len(pairs)
