"""Verify released checks against the two project workbooks, without opening a model."""

import json
import posixpath
import sys
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile

PACKAGE = Path(__file__).resolve().parents[1]
BOOKS = PACKAGE.parents[1] / "docs/validateCLI"
CATALOG = PACKAGE / "catalog/v1"
NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
REL = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"


def worksheet_rows(xml, strings):
    for row in ET.fromstring(xml).iter(NS + "row"):
        values = {}
        for cell in row.findall(NS + "c"):
            column = cell.attrib["r"].rstrip("0123456789")
            value = cell.findtext(NS + "v", "")
            if cell.get("t") == "s":
                value = strings[int(value)]
            elif cell.get("t") == "inlineStr":
                value = "".join(t.text or "" for t in cell.iter(NS + "t"))
            values[column] = value
        yield int(row.attrib["r"]), values


ENTITY_HEADERS = ("检查项", "字段键", "通用", "产品", "设计冻结",
                  "类型与单位／模型标记", "基本要求与适用条件", "是否启用")


def read_workbook(path):
    with ZipFile(path) as archive:
        strings = (["".join(t.text or "" for t in si.iter(NS + "t"))
                    for si in ET.fromstring(archive.read("xl/sharedStrings.xml"))]
                   if "xl/sharedStrings.xml" in archive.namelist() else [])
        rels = {r.get("Id"): r.get("Target") for r in
                ET.fromstring(archive.read("xl/_rels/workbook.xml.rels"))}
        sheets = list(ET.fromstring(archive.read("xl/workbook.xml")).iter(NS + "sheet"))
        if sheets[0].get("name") != "封面" or sheets[-1].get("name") != "需进一步分析":
            raise ValueError(f"{path.name} 缺少封面或末页")
        for sheet in sheets[1:-1]:
            target = posixpath.join("xl", rels[sheet.get(REL)]).lstrip("/")
            values = dict(worksheet_rows(archive.read(target), strings))
            name = sheet.get("name")
            header = {v:k for k,v in values[3].items()}
            if set(header) != set(ENTITY_HEADERS):
                raise ValueError(f"{path.name} · {name}!3 表头不一致")
            type_id = values[2]["A"].split("·")[-1].strip()
            rows = {n:{k:v.get(col, "") for k,col in header.items()}
                    for n,v in values.items() if n >= 4 and v.get(header["检查项"])}
            yield name, type_id, rows


def reviewed_rows():
    enabled, sheets = {}, {}
    for path in sorted(BOOKS.glob("*.xlsx")):
        geometry = "几何" in path.name
        directory = {}
        for name, type_id, rows in read_workbook(path):
            directory[name] = type_id
            for n, row in rows.items():
                marks = [row[k] for k in ("通用","产品")]
                flag = row["是否启用"]
                at = f"{path.name} · {name}!{n}"
                if flag not in ("是","否") or not set(marks) <= {"√","—","待核"}:
                    raise ValueError(f"{at} 启用或阶段标记无效")
                if row["设计冻结"] not in ("√","—","待核",""):
                    raise ValueError(f"{at} 冻结标记无效")
                if flag == "否":
                    continue
                if geometry or "待核" in marks or "√" not in marks:
                    raise ValueError(f"{at} 尚不可执行")
                stages = [v for v,m in zip(("preliminary","construction"),marks) if m=="√"]
                enabled[name,n] = (type_id, row["检查项"],row["字段键"],stages)
        if sheets and sheets != directory:
            raise ValueError("两本工作簿的实体页或类型 ID 不一致")
        sheets = directory
    return enabled, sheets


def compile_rules(enabled, sheets, root):
    index, ids, covered = {}, set(), set()
    for file in sorted(root.rglob("*.json")):
        entry = json.loads(file.read_text(encoding="utf8"))
        typ = entry["entityTypeId"]
        if typ in index:
            raise ValueError(f"{file}: 重复类型 {typ}")
        for rule in entry["requirements"]:
            loc = (rule["sheet"],rule["row"])
            at = f"{file.name} · {loc[0]}!{loc[1]}"
            if loc not in enabled:
                raise ValueError(f"{at}: 条目未启用或行不存在")
            primary, label, key, stages = enabled[loc]
            if (rule["id"] in ids or rule["check"] != "present" or rule["item"] != label
                    or rule["stages"] != stages or not rule["key"]
                    or (key and key != rule["key"])
                    or rule["level"] not in ("instance","component")
                    or (rule.get("parentTypeId") or typ) != primary):
                raise ValueError(f"{at}: 标识、来源、阶段或受检对象冲突")
            ids.add(rule["id"])
            covered.add(loc)
        index[typ] = entry
    if covered != set(enabled) or set(sheets.values()) - index.keys():
        raise ValueError(f"缺少实体或已启用的映射: {sorted(set(enabled)-covered)[:10]}")
    return index


def verify_preview():
    """Reject drift into enabled rules and silent workbook row shifts."""
    policy = json.loads((CATALOG / "mechanism-preview.json").read_text(encoding="utf8"))
    sheets = {name: (typ, rows) for name, typ, rows in read_workbook(BOOKS / "GIM实体属性细度表.xlsx")}
    seen = set()
    for route in policy["paths"]:
        owner, rows = sheets[route["sheet"]]
        for offset, field in enumerate(policy["fields"]):
            number = route["first"] + offset
            row = rows[number]
            key = (route["sheet"], number)
            if (key in seen or owner != route["parentTypeId"] or row["是否启用"] != "否"
                    or row["产品"] != "√" or row["检查项"] != route["group"] + "／" + field):
                raise ValueError(f"机构箱旁路试算与工作簿不一致: {key}")
            seen.add(key)


if __name__ == "__main__":
    verify_preview()
    sys.stdout.reconfigure(encoding="utf-8")
    enabled, sheets = reviewed_rows()
    index = compile_rules(enabled, sheets, CATALOG / "entities")
    output = CATALOG / "entity-coverage.json"
    if "--write-coverage" in sys.argv:
        output.write_text(json.dumps(index, ensure_ascii=False, separators=(",", ":"))+"\n", encoding="utf8")
    elif json.loads(output.read_text(encoding="utf8")) != index:
        raise ValueError("生成的实体规则目录已过期，请运行 --write-coverage")
    print(f"{len(sheets)} entity sheets per workbook, {len(enabled)} enabled attribute rows, "
          f"{sum(len(e['requirements']) for e in index.values())} bindings; geometry disabled")
