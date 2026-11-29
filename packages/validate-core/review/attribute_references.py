"""Resolve non-assertion rows and shared table cells to their original coordinates."""

from collections import defaultdict


SCOPE_ROWS = {
    "工程属性叠加", "属性适用性", "专属属性字段覆盖边界",
    "系统范围不等于设备属性", "部件属性适用性", "按地物子型选字段", "通用条款不单设字段",
}
ARRESTER_SHEETS = {"B.85": "直流避雷器", "B.86": "直流滤波避雷器"}
ARRESTER_INDEX = {"直流避雷器", "直流滤波避雷器", "直流避雷器·直流滤波避雷器"}


def cell(row):
    return tuple(str(row[i] or "").strip() for i in (2, 3, 4, 6))


def shared_targets(sheet, table):
    if sheet in ARRESTER_INDEX and table in ARRESTER_SHEETS and sheet != ARRESTER_SHEETS[table]:
        return {ARRESTER_SHEETS[table]}
    if sheet == "动力箱·照明箱·检修箱" and table == "C.24":
        return {"动力箱", "照明箱", "检修箱"}
    return set()


def reconcile(unresolved, sources, short_table):
    by_cell = defaultdict(list)
    for coord, (_, row, _) in sources.items():
        by_cell[cell(row)].append(coord)
    blocked, references = [], []
    for record in unresolved:
        _, sheet, number, reason = record
        _, row, origin = sources[sheet, number]
        targets = shared_targets(sheet, short_table(str(row[6] or "")))
        links = [list(c) for c in by_cell[cell(row)] if c[0] in targets]
        if targets and {c[0] for c in links} == targets:
            kind = "shared-field"
        elif not row[4] and row[2] in SCOPE_ROWS:
            kind = "scope-note"
        elif reason == "表 B.69 此字段属于共表中的其他设施":
            kind = "outside-subtype"
        else:
            blocked.append(record)
            continue
        references.append(record[:3] + [{
            "kind": kind, "field": row[2], "description": row[5], "scopeNote": row[8],
            "sourceRef": origin["sourceRef"], "pdfPages": origin["pdfPages"], "targets": sorted(links),
        }])
    return blocked, sorted(references)
