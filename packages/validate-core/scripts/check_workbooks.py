"""Verify released checks against the two project workbooks, without opening a model."""

import json
import posixpath
import sys
from collections import defaultdict
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile

PACKAGE = Path(__file__).resolve().parents[1]
BOOKS = PACKAGE.parents[1] / "docs/validateCLI"
CATALOG = PACKAGE / "catalog/v1"
NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
REL = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"


def released_rows():
    rows = defaultdict(set)
    for rule in json.loads((CATALOG / "rules.json").read_text(encoding="utf8"))["rules"]:
        ref = rule["sourceRef"]
        for loc in [ref, *(b["sourceRef"] for b in rule.get("bindings", []))]:
            rows[ref["workbook"], loc["sheet"], loc["row"]].add(rule["ruleId"])
    data = json.loads((CATALOG / "attribute-coverage.json").read_text(encoding="utf8"))
    for key, suffix in [("rows", ""), ("partialRows", "/layout")]:
        for sheet, n, *_ in data[key]:
            rows["GIM实体属性细度表.xlsx", sheet, n].add(f"attribute.v1/{sheet}/{n}{suffix}")
    return rows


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


def verify(path, released):
    with ZipFile(path) as archive:
        strings = []
        if "xl/sharedStrings.xml" in archive.namelist():
            strings = ["".join(t.text or "" for t in si.iter(NS+"t"))
                       for si in ET.fromstring(archive.read("xl/sharedStrings.xml"))]
        rels = {r.get("Id"): r.get("Target") for r in ET.fromstring(archive.read("xl/_rels/workbook.xml.rels"))}
        sheets = list(ET.fromstring(archive.read("xl/workbook.xml")).iter(NS+"sheet"))
        names = [s.attrib["name"] for s in sheets]
        if names[0] != "封面" or names[-1] != "需进一步分析":
            raise ValueError(f"{path.name} 缺少封面或末页")
        count = 0
        for sheet in sheets[1:-1]:
            name = sheet.get("name")
            target = posixpath.join("xl", rels[sheet.get(REL)]).lstrip("/")
            for n, values in worksheet_rows(archive.read(target), strings):
                if n < 4:
                    continue
                if not values.get("A"):
                    continue
                expected = released.pop((path.name, name, n), set())
                if set(values.get("G", "").splitlines()) != expected:
                    raise ValueError(f"{path.name} · {name}!{n} 的已发布检查与规则目录不一致")
                count += 1
    print(f"{path.name}: {len(names)-2} entity sheets, {count} entries")
    return names[1:-1]


def coverage_inventory():
    """Index published requirements by sheet for coverage gaps. This does not create executable rules."""
    output = {}
    for path in sorted(BOOKS.glob("*.xlsx")):
        dimension = "attribute" if "属性" in path.name else "geometry"
        with ZipFile(path) as archive:
            strings = ["".join(t.text or "" for t in si.iter(NS+"t"))
                       for si in ET.fromstring(archive.read("xl/sharedStrings.xml"))] if "xl/sharedStrings.xml" in archive.namelist() else []
            rels = {r.get("Id"): r.get("Target") for r in ET.fromstring(archive.read("xl/_rels/workbook.xml.rels"))}
            sheets = list(ET.fromstring(archive.read("xl/workbook.xml")).iter(NS+"sheet"))
            for sheet in sheets[1:-1]:
                name = sheet.get("name")
                rows = dict(worksheet_rows(archive.read(posixpath.join("xl", rels[sheet.get(REL)]).lstrip("/")), strings))
                parts = rows[2]["A"].split("·")
                type_id = parts[-1].strip()
                if ":" not in type_id:
                    continue
                entry = output.setdefault(type_id, {"name": rows[1]["A"], "sheets": {}})
                gaps = []
                for n, row in rows.items():
                    if n < 4 or not row.get("A") or row.get("G"):
                        continue
                    if dimension == "attribute" and "必填" not in row.get("E", ""):
                        continue
                    if dimension == "geometry" and row.get("E", "").startswith(("宜", "可选", "选填")):
                        continue
                    scope = row.get("C", "")
                    stages = [k for k, label in [("preliminary", "通用"), ("construction", "产品")]
                              if label in scope and label+"=—" not in scope and label+"=×" not in scope and label+"=空" not in scope]
                    gaps.append([n, row["A"], stages])
                entry["sheets"].setdefault(dimension, []).append([name, gaps])
    return output

if __name__ == "__main__":
    # Keep workbook names readable when Windows CI redirects stdout to a log.
    sys.stdout.reconfigure(encoding="utf-8")
    released = released_rows()
    attributes = verify(BOOKS / "GIM实体属性细度表.xlsx", released)
    geometry = verify(BOOKS / "GIM实体几何细度表.xlsx", released)
    if set(attributes) != set(geometry) or released:
        raise ValueError("实体页目录不一致，或发布规则缺少对应的工作簿行")
    inventory = CATALOG / "entity-coverage.json"
    if "--write-coverage" in sys.argv:
        inventory.write_text(json.dumps(coverage_inventory(), ensure_ascii=False, separators=(",", ":"))+"\n",encoding="utf8")
    elif json.loads(inventory.read_text(encoding="utf8")) != coverage_inventory():
        raise ValueError("实体覆盖目录与工作簿不一致，请运行 --write-coverage")
