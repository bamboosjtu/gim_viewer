"""Prepare scalar assertions and residual obligations from locally reconciled standard rows."""

import argparse
from collections import defaultdict
import hashlib
import json
from pathlib import Path
import re
import unicodedata

from openpyxl import load_workbook
from attribute_obligations import deferred_proof
from attribute_references import reconcile
from station_attributes import PART_CLASSES, station_binding
from verify_sources import Standard

ROOT = Path(__file__).resolve().parents[1]
TEMPLATE_TABLES = json.loads((ROOT / "catalog/v1/line-template-tables.json").read_text(encoding="utf8"))
SCALAR = {"字符型": "text", "浮点型": "float", "整型": "integer", "整数型": "integer"}
WIRE_TYPES = {"line:" + name for name in ("CONDUCTOR", "GROUNDWIRE", "OPGW", "ADSS")}
WIRE_ACCESSORIES = {"line:SPACER", "line:DAMPER"}
CROSS_TYPES = {"line:annex:" + name for name in (
    "铁路", "房屋", "等级公路", "树木/林木区", "河流", "与线路相交的架空输电线路", "通信线、地下通信线",
)}
FOUNDATION_TYPES = {"line:annex:" + name for name in (
    "挖孔桩/灌注桩单桩基础", "承台挖孔桩/承台灌注桩基础", "直锚式岩石锚桩基础",
    "承台式岩石锚桩基础", "嵌固式岩石锚桩基础", "斜锚式岩石锚桩基础", "掏挖基础",
    "台阶基础", "台阶底板基础", "斜坡底板基础", "复合式沉井基础", "筏板基础",
    "直埋式基础", "钢套筒式基础", "装配式直柱固接型基础", "装配式直柱铰接型基础",
    "装配式金属支架型基础", "装配式混凝土构件支架型基础",
)}
SUPPORTED_LINE = WIRE_TYPES | WIRE_ACCESSORIES | CROSS_TYPES | FOUNDATION_TYPES | {"line:TOWER", "line:STRING"}
ELIGIBLE_LINE = {"必填候选", "选填"}
SPECIAL = re.compile(r"条件|冲突|待确认|不单设|例外|组合|由程序|自动计算|按实际|如有|如果有|仅当|如果|根据|可不填|图纸|视情况")
MARK = re.compile(r"(?:^|；)(通用|产品|冻结|是否必填|类型|单位)=([^；]+)")
# PDF 23 was checked visually: these adjacent cells join in the text layer.
JOINED_LINE_COLUMNS = {
    ("B.18", "externalDiameterRange"),
    ("B.20", "externalDiameterRange"),
    ("B.20", "vibrationDamperWeight"),
}
LINE_CONDITIONS = {
    ("line:TOWER", "B.27", "depth"): "reinforcedConcretePole",
    ("line:TOWER", "B.27", "poleNumber"): "concreteOrTubularSteelPole",
    ("line:TOWER", "B.27", "grounding"): "hasGroundingModel",
    ("line:STRING", "B.10", "dischargeGap"): "hasDischargeGap",
}
SHARED_ENGINEERING_TABLES = {"3": "equipment:", "9": "material:"}
# Object-scoped delivery facts for table B.49. The field under test cannot
# establish its own applicability.
FOUNDATION_CONDITIONS = {
    "rotateAngle": "foundationSlabRotated",
    "foudationBoltLevel": "foundationAnchorBolts",
    "foudationBoltType": "foundationAnchorBolts",
    "boltNumber": "foundationAnchorBolts",
    "wallConcreteGrade": "foundationLining",
    "wallVol": "foundationLining",
    "wallSteelGrade": "foundationLining",
    "wallSteelWeight": "foundationLining",
}
CROSSWALK_LABELS = {
    ("3", "电压等级a"): "电压等级",
    ("3", "相序b"): "相序",
    ("3", "极性c"): "极性",
    ("3", "三维设计模型编码d"): "三维设计模型编码",
    ("3", "附件名称e"): "附件名称",
    ("B.16", "直流电流测量系统的精度(10%Id~134%Id)"): "直流电流测量系统的精度(10%I~134%I)dd",
    ("B.16", "直流电流测量系统的精度(134%Id~300%Id)"): "直流电流测量系统的精度(134%I~300%I)dd",
    ("B.16", "直流电流测量系统的精度(300%Id~600%Id)"): "直流电流测量系统的精度(300%I~600%I)dd",
    ("B.75", "最大持续运行电流ICont*"): "最大持续运行电流I*Cont",
}


def compact(value):
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", str(value or "")))


def short_table(value):
    matches = re.findall(r"表\s*([A-F]\s*\.\s*\d+|\d+)", value, re.I)
    return compact(matches[-1]) if matches else ""


def read_json(path):
    return json.loads(path.read_text(encoding="utf8"))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def covered_rows(records):
    for record in records:
        for span in record["rows"].split(","):
            a, _, b = span.partition("-")
            for index in range(int(a), int(b or a) + 1):
                yield index, record


def authored_rule_keys(catalog):
    keys = set()
    for rule in catalog["rules"]:
        source = rule["sourceRef"]
        if rule["dimension"] != "attribute":
            continue
        keys.add((source["sheet"], source["row"]))
        keys.update((b["sourceRef"]["sheet"], b["sourceRef"]["row"]) for b in rule.get("bindings", []))
    return keys


def station_section(row, type_id, table):
    note = str(row[8] or "").split("；", 1)[0]
    if note == "工程属性 共用工程属性，按该实体所属对象套用。":
        category = SHARED_ENGINEERING_TABLES.get(table)
        return "工程属性" if category and type_id.startswith(category) else None
    return {"技术属性": "技术属性", "工程属性": "工程属性"}.get(note)


def line_section(entity_type, row):
    context = str(row[1] or "").split("｜")[-1]
    if entity_type == "line:TOWER":
        return {"杆塔模板": ("template", "模板技术属性"), "塔位实例": ("instance", "工程属性")}.get(context)
    if entity_type in WIRE_TYPES | WIRE_ACCESSORIES | FOUNDATION_TYPES | {"line:STRING"}:
        return {"属性信息": ("template", "模板技术属性"), "工程信息": ("instance", "工程属性")}.get(context)
    return ("instance", "地物属性")


def classify(entry, row, evidence, known_station, line_standard, components, station_standard):
    type_id = entry["attribute"]["splitKey"]
    station = entry["discipline"] == "substation"
    item, machine = str(row[2] or ""), str(row[3] or "")
    marks = dict(MARK.findall(str(row[4] or "")))
    table = short_table(str(row[6] or ""))
    physical_template = not station and type_id.removeprefix("line:") in TEMPLATE_TABLES.get(table, ())
    scalar = SCALAR.get(marks.get("类型"))
    if table == "B.53" and machine == "windDirection" and marks.get("类型") == "字符串":
        scalar = "text"
    joined_columns = not station and (table, machine) in JOINED_LINE_COLUMNS
    # In B.69 the Chinese label spans two lines in several cells, while the
    # key, type, unit and mandatory mark remain on the same physical row.
    facility_field = physical_template and table == "B.69" and (machine, item) in {
        ("H1", "基底逆坡高度"), ("B1", "基底宽度"), ("B2", "墙顶宽度"),
        ("B3", "防撞桩截面宽度"), ("B4", "防撞桩截面长度"),
        ("deep", "基脚埋深"), ("volume", "浆砌块石体积"),
    }
    reviewed_cell = evidence["sourceMatch"] == "reviewed-grid-cell"
    if (evidence["sourceMatch"] != "field-located" and not reviewed_cell and not joined_columns and not facility_field) or not table or not scalar:
        return None, "原文列或字段映射待复核"
    if reviewed_cell and ("及持续时间" in item and marks.get("单位") == "kA/s" or item.endswith("—")
                          or (scalar == "float" and marks.get("单位") == "kV/kA")):
        return None, "原表单元格已核定，组合值或原始字段别名仍需确认"
    description = str(row[5] or "")
    detail = description.partition("说明：")[2]
    parent_type = None
    additional_parts = []
    binding = station_binding(type_id, table, item, str(row[8] or "")) if station else None
    conditions = []
    bound_section = None
    if binding:
        item, bound_section, conditions = binding
    if type_id in FOUNDATION_TYPES and table == "B.49" and machine in FOUNDATION_CONDITIONS:
        conditions = [FOUNDATION_CONDITIONS[machine]]
    if (type_id, table, machine) in LINE_CONDITIONS:
        conditions = [LINE_CONDITIONS[type_id, table, machine]]
    if physical_template and table == "B.69" and machine == "heighTrange":
        return None, "原表单元格已核定，组合值或原始字段别名仍需确认"
    if physical_template and table == "B.69":
        wall = type_id in {"line:BANK", "line:SLOPE_PROTECTION", "line:WATER_DAM"}
        if (machine in {"H1", "B1", "B2"} and not wall) or (machine in {"B3", "B4"} and type_id != "line:FENDER_PILE"):
            return None, "表 B.69 此字段属于共表中的其他设施"
        if machine == "volume":
            conditions = ["hasMortaredRubble"]
    if station and type_id in known_station and str(row[8] or "").startswith("部件技术属性"):
        heading, separator, field = item.partition("／")
        role = compact(heading).removesuffix("(如有)")
        part_type = components.get(role)
        if (not part_type and role in PART_CLASSES
                and str(row[8] or "") == "部件技术属性" and not SPECIAL.search(detail + str(row[9] or ""))):
            class_ids, role_conditions = PART_CLASSES[role]
            part_type, *additional_parts = ["equipment:" + x for x in class_ids]
            assert {part_type, *additional_parts} <= known_station
            conditions.extend(role_conditions)
        if (table in {"B.2", "B.6"} and type_id in {"equipment:oilimmersedtransformer", "equipment:convertertransformer"}
                and heading == "高压套管/中压套管/低压套管/中性点套管"):
            part_type, *additional_parts = [components[part] for part in heading.split("/")]
        if separator and part_type and type_id.startswith("equipment:"):
            parent_type, type_id, item = type_id, part_type, field.strip()
    literal_slash = (station and (item == "通用/标准设备编号" or re.search(r"(?:8/20|30/60)us", item, re.I)) and
                     (reviewed_cell or any(compact(item) in compact(text) for page, text in station_standard.tables[table]
                         if page in evidence["pdfPages"])))
    if (not item or (not literal_slash and any(x in item for x in ("／", "/", "…", "~", "～"))) or
            (not binding and not conditions and not facility_field and SPECIAL.search(detail + str(row[8] or "") + str(row[9] or "")))):
        return None, "需要对象条件、组合字段或独立来源"
    if station:
        section = "部件技术属性" if parent_type else bound_section or station_section(row, type_id, table)
        if ((type_id not in known_station and not parent_type) or not section
                or ("项目补充" in entry["mapping"] and "independentEquipment" not in conditions)
                or (not binding and "需核对象" in str(entry["appendix"]))):
            return None, "变电实体或属性区段待确认"
        # The table 3 note describes its ticks as recommended. Other ticks alone
        # establish model depth, never a mandatory missing-value violation.
        level = "component" if parent_type else "instance"
        models = [model for mark, model in (("通用", "generic"), ("产品", "product")) if marks.get(mark) == "√"]
        optional_engineering = (
            section == "工程属性" and table in {str(n) for n in range(3, 19)} and
            marks.get("是否必填") == "—" and marks.get("通用") == marks.get("产品") == "—"
        )
        if optional_engineering:
            models = ["generic", "product"]
        if (not models and section in {"技术属性", "部件技术属性"}
                and marks.get("通用") == marks.get("产品") == "—"
                and str(row[8] or "") in {"技术属性", "部件技术属性"}
                and marks.get("是否必填") is None):
            models = ["generic", "product"]
            conditions.append("includeOptionalTechnicalAttributes")
        if not models:
            return None, "模型列未给出适用证据"
        if entry["attribute"]["splitKey"] == "equipment:electronicta" and table in {"B.15", "B.16"}:
            conditions.append("!dcEquipment" if table == "B.15" else "dcEquipment")
        if entry["attribute"]["splitKey"] == "equipment:electromagneticta" and table == "B.13":
            conditions.append("zeroFluxCT")
        requirement = "recommended" if marks.get("是否必填") == "√" else "optional"
        key = item
    else:
        target = ("template", "模板技术属性") if physical_template else line_section(type_id, row)
        if ((not physical_template and type_id not in SUPPORTED_LINE) or not target
                or (not conditions and not facility_field and str(row[9] or "") not in ELIGIBLE_LINE)):
            return None, "线路模板、实例或适用条件待确认"
        if not re.fullmatch(r"[0-9A-Za-z][0-9A-Za-z_.]*", machine) or marks.get("是否必填") not in {"Y", "N"}:
            return None, "线路字段标识或必填标记待确认"
        separator = r"\s*" if joined_columns else r"\s+"
        mark = re.compile(r"(?<!\S)" + re.escape(machine) + separator + marks["是否必填"] + r"(?![A-Za-z])")
        # The right-hand Y is wrapped within this physical row in PDF 27/42.
        if (table, machine) in {("B.27", "towerHeight"), ("B.48", "steelGrade")}:
            mark = re.compile(r"\b" + machine + r"\b[^\n]*\n[ \t]+Y\b")
        if not reviewed_cell and not any(mark.search(text) for page, text in line_standard.tables[table] if page in evidence["pdfPages"]):
            return None, "原表同行的线路标识与必填标记待复核"
        level, section = target
        models = ["generic", "product"]
        requirement = "required" if marks["是否必填"] == "Y" else "optional"
        if facility_field and type_id == "line:PASSIVE_PROTECTIVE_SCREENING" and machine == "deep":
            requirement = "optional"
        key = machine
        if type_id in WIRE_ACCESSORIES and machine == "wirePoint":
            scalar = "wire-point-layout"
    unit = marks.get("单位", "")
    if scalar in {"float", "integer"} and ("×" in unit or "×" in item):
        axes = unit.split("×")
        if scalar != "float" or len(axes) not in {2, 3} or set(axes) - {"m", "mm", "cm"}:
            return None, "原表要求多轴尺寸，需按各轴和单位核对"
        scalar = "float-dimensions"
    if type_id in WIRE_ACCESSORIES and key == "externalDiameterRange":
        scalar = "diameter-range-or-zero" if table == "B.18" else "diameter-range"
    if scalar in {"float", "integer"} and re.search(r"分[隔割]", detail):
        scalar += "-list"
    if table == "B.48" and key == "steelGrade":
        scalar = "text-list"
    constraint = "yes-no" if "填是或否" in detail or "填写是或否" in detail or (
        type_id in WIRE_ACCESSORIES and key in {"isPhase", "isEntanglement"} and "是、否" in detail
    ) else ""
    if table == "B.74" and key == "roofType":
        constraint = "roof-type"
    if station and table == "3" and key == "极性":
        constraint = "equipment-polarity"
    if (type_id == "equipment:hgis" and table == "B.30" and key == "额定电流"
            and section == "技术属性" and scalar == "float"):
        constraint = "hgis-rated-current"
    if table == "B.14" and key == "material":
        constraint = "disc-insulator-material"
    if table == "B.54" and key == "monitoringScope":
        constraint = "minimum-maximum"
    if table == "B.27" and key == "poleNumber":
        constraint = "pole-number"
    assertion = [type_id, level, section, item, key, scalar, requirement, models, table,
                 evidence["pdfPages"][0], unit, str(row[4] or ""), constraint, parent_type]
    if conditions or additional_parts:
        assertion.append(conditions)
    if additional_parts:
        assertion.append(additional_parts)
    return assertion, None


def review_crosswalk(reference, combined):
    rows = []
    tables = {}
    for entry in combined:
        for row, _, values in entry:
            table = short_table(str(values[6] or ""))
            field = compact(str(values[2] or "").split("／")[-1])
            if table and field:
                tables.setdefault((table, field), []).append([entry.sheet, row])
    for keyword in ("属性信息", "工程信息"):
        path = next(reference.glob(f"*{keyword}细读*.xlsx"))
        book = load_workbook(path, read_only=True, data_only=True)
        source_rows = []
        for sheet in book.worksheets[1:]:
            header = re.match(r"表([A-F]?\s*\.?\s*\d+)", sheet.title)
            if not header:
                continue
            table = compact(header[1])
            for number, values in enumerate(sheet.values, 1):
                if number <= 4 or not values[0]:
                    continue
                field = compact(values[0])
                field = CROSSWALK_LABELS.get((table, field), field)
                candidates = tables.get((table, field), [])
                if values[1] in SCALAR and candidates:
                    decision = "mapped"
                elif values[1] in SCALAR:
                    decision = "field-context"
                else:
                    decision = "note-or-layout"
                source_rows.append([sheet.title, number, table, str(values[0]), decision, candidates])
        rows.append({"workbook":path.name,"sha256":sha(path),"rows":source_rows})
        book.close()
    return rows


class SheetRows(list):
    def __init__(self, sheet, rows):
        super().__init__(rows)
        self.sheet = sheet


def build(workbooks, reference, cache):
    ledger = read_json(ROOT / "review/entity-coverage-v1.json")
    path = workbooks / "GIM实体属性细度表.xlsx"
    assert sha(path) == ledger["sourceSha256"]["属性"], "属性分册发生变化，请先重做原文核对"
    cache.mkdir(parents=True, exist_ok=True)
    standard = Standard(next(reference.glob("*建模规范第2部分*.pdf")), cache)
    station_standard = Standard(next(reference.glob("*11810.1*.pdf")), cache)
    assert station_standard.sha == ledger["sourceSha256"]["substation"], "变电标准发生变化，请先重做原文核对"
    reviewed_cells = {}
    for domain, pdf in (("station", station_standard), ("line", standard)):
        register = read_json(ROOT / f"review/{domain}-attribute-cells-v1.json")
        assert register["pdfSha256"] == pdf.sha and register["workbookSha256"] == ledger["sourceSha256"]["属性"]
        for cell in register["cells"]:
            coordinate = (cell[0], cell[1])
            assert coordinate not in reviewed_cells, coordinate
            reviewed_cells[coordinate] = cell
    assert standard.sha == ledger["sourceSha256"]["line"], "线路标准发生变化，请先重做原文核对"
    book = load_workbook(path, read_only=True, data_only=True)
    authored = authored_rule_keys(read_json(ROOT / "catalog/v1/rules.json"))
    sdk = ROOT.parent / "gim-sdk/src/semantic/catalog/standardCatalog.json"
    known_station = {x["id"] for x in read_json(sdk)["items"]}
    parts = read_json(sdk.with_name("catalog.json"))["components"]
    components = {"油枕": "component:expansion_tank"}
    components.update({compact(part["label"]): "component:" + part["id"] for part in parts})
    candidates, unresolved, combined = [], [], []
    partial = []
    sources = {}
    for entry in ledger["entries"]:
        sheet = entry["sheet"]
        data = list(book[sheet].values)
        lines = [(n, evidence, data[n - 1]) for n, evidence in covered_rows(entry["attribute"]["records"])]
        if entry["discipline"] == "substation":
            combined.append(SheetRows(sheet, lines))
        for n, evidence, values in lines:
            cell = reviewed_cells.pop((sheet, n), None)
            if cell:
                assert (cell[2] == short_table(evidence["sourceRef"]) and cell[3] in evidence["pdfPages"]
                        and cell[6:8] == [values[2], values[4]]
                        and (len(cell) == 8 or cell[8] == values[3])), (sheet, n)
                evidence = {**evidence, "sourceMatch": "reviewed-grid-cell", "pdfPages": [cell[3]]}
            sources[sheet, n] = (entry, values, evidence)
            if (sheet, n) in authored:
                continue
            rule, reason = classify(entry, values, evidence, known_station, standard, components, station_standard)
            if rule and rule[5] == "wire-point-layout":
                partial.append([sheet, n, entry["discipline"], *rule])
                unresolved.append([rule[0], sheet, n, "表 B.18 的编号说明与示例需分别核定"])
            elif rule:
                candidates.append([sheet, n, entry["discipline"], *rule])
            else:
                unresolved.append([entry["attribute"]["splitKey"], sheet, n, reason])
    book.close()
    assert not reviewed_cells, "存在未登记的分册坐标"
    assert len(authored) + len(candidates) + len(unresolved) == 4374
    groups = defaultdict(list)
    for row in candidates:
        for slot in dispatch_slots(row):
            groups[slot].append(row)
    # Multiple rows for the same field and owner can carry different meanings.
    rules = []
    overlaps = {}
    for row in candidates:
        conflict = {(other[0], other[1]) for slot in dispatch_slots(row) for other in groups[slot]
                    if other is not row and not disjoint_conditions(row, other)}
        if conflict:
            overlaps[row[0], row[1]] = sorted(map(list, conflict))
            owner = sources[row[0], row[1]][0]["attribute"]["splitKey"]
            unresolved.append([owner, row[0], row[1], "同一类型和载体有重复字段定义"])
        else:
            rules.append(row)
    unresolved, references = reconcile(unresolved, sources, short_table)
    deferred = [row + [deferred_proof(*sources[row[1], row[2]], row[3], known_station, components)] for row in sorted(unresolved)]
    partial_ids = {(r[0], r[1]): f"attribute.v1/{r[0]}/{r[1]}/layout" for r in partial}
    for _, sheet, number, _, proof in deferred:
        if (sheet, number) in overlaps:
            proof["conflictingRows"] = overlaps[sheet, number]
        if (sheet, number) in partial_ids:
            proof["partialRuleIds"] = [partial_ids[sheet, number]]
    crosswalk = review_crosswalk(reference, combined)
    return {"version": 1, "sourceFingerprint": sha(path), "rows": sorted(rules), "deferred": deferred,
            "partialRows": partial, "referenceRows": references, "supportingWorkbooks":crosswalk}


def disjoint_conditions(first, second):
    left = first[17] if len(first) > 17 else []
    right = second[17] if len(second) > 17 else []
    return any((key[1:] if key.startswith("!") else "!" + key) in right for key in left)


def dispatch_slots(row):
    for type_id in [row[3], *(row[18] if len(row) > 18 else ())]:
        yield (type_id, row[4], row[5], row[7], row[16])

def write_data(path, data):
    def render(value, indent=0):
        padding = " " * indent
        if isinstance(value, dict):
            lines = [padding + "  " + json.dumps(key) + ": " + render(item, indent+2)
                     for key, item in value.items()]
            return "{\n" + ",\n".join(lines) + "\n" + padding + "}"
        if isinstance(value, list) and value and isinstance(value[0], (dict, list)):
            lines = [padding + "  " + (render(item, indent+2) if isinstance(item, dict)
                     else json.dumps(item, ensure_ascii=False)) for item in value]
            return "[\n" + ",\n".join(lines) + "\n" + padding + "]"
        return json.dumps(value, ensure_ascii=False)
    path.write_text(render(data) + "\n", encoding="utf8")

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workbooks", type=Path)
    parser.add_argument("reference", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--cache", required=True, type=Path)
    args = parser.parse_args()
    data = build(args.workbooks, args.reference, args.cache)
    write_data(args.output, data)
    print(len(data["rows"]), "scalar rules;", len(data["deferred"]), "deferred requirements")
