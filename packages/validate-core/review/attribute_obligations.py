"""Record the prerequisites for each attribute row held outside the executable catalog."""

import re
from station_attributes import PART_CLASSES


_NOTE = re.compile(r"条件|适用|先确认|仅|有护壁|标记|合并|待核|例外|单设")
_DERIVED = re.compile(r"(?:由程序|软件)自动(?:生成|计算)|计算得到|从图纸")


def _require(kind, detail):
    return {"kind": kind, "detail": detail}


def _carrier(entry, owner, section, field, heading):
    entity = entry["entity"]
    if entry["discipline"] == "line":
        if owner == "属性信息" or owner == "杆塔模板":
            return f"通过 {entity} 的实际 OBJECTMODELPOINTER 绑定 DEV，并完整读取 DEV.BASEFAMILY 的「{field}」。"
        if entry["category"] == "通道地物":
            return f"确认 CROSS 引用的实际地物子型为 {entity}，并完整读取地物 CBM.BASEFAMILY 的「{field}」。"
        if owner in {"工程信息", "塔位实例"}:
            return f"绑定实际 {entity} 实例，完整读取实例 CBM.BASEFAMILY 的「{field}」。"
        return f"确认 {entity} 对应的交互文件类型和实际引用，再从已核定层级的 FAM 读取「{field}」。"
    if section == "部件技术属性":
        return f"按实际装配关系把 {entity} 的 {heading or field} 绑定到唯一部件，完整读取部件自己的技术属性 FAM 或 IFC PropertySet 中的「{field}」。"
    if section in {"工程属性", "技术属性"}:
        return f"绑定 {entity} 实例到完整且已分类的{section} FAM 或 IFC PropertySet，提供原始「{field}」及字段类型。"
    return f"先确认 {entity} 的规范归类和「{field}」属于哪个属性区段及承载层级，再绑定到已完整读取的 FAM 或 IFC PropertySet。"


def _source_need(reason, label, key, marks, source_match):
    field = f"「{label}」" + (f"（{key}）" if key else "")
    if reason.startswith("表 B.18"):
        return _require("source", "核定表 B.18 中从 0 开始的编号要求与从 1 开始的示例，提供按模型原点计量的接线点序列及 mm 单位。")
    if reason == "同一类型和载体有重复字段定义":
        return _require("source", f"对照 {field} 的各行原表列、适用子型和载体，确认是重用同一字段还是应各自绑定。")
    if reason.startswith("原表同行"):
        return _require("source", f"核对 {field} 原文同行的必填列（分册标记 {marks}），为原表空白或跨行值取得权威释义。")
    if reason.startswith("原文列"):
        return _require("source", f"在已登记原文位置核定 {field} 的表段、原始字段名、数据类型和适用列（当前定位 {source_match}）。")
    if reason.startswith("原表单元格已核定"):
        return _require("value-contract", f"核对 {field} 的载体原始键和单位 {marks} 所指的分量，提供真实取值及其拆分约定。")
    return None


def _condition_needs(entry, reason, field, marks, description, note, status):
    evidence = []
    if _DERIVED.search(description + note):
        evidence.append(_require("derived-origin", f"提供「{field}」的生成程序或计算基准、输入以及可追溯的工程结果。"))
    if "需核对象" in str(entry["appendix"]):
        evidence.append(_require("target", f"证明实际 {entry['entity']} 对象属于该附录的对象语境、材质或子型，并绑定具体实例。"))
    if reason.startswith("模型列"):
        evidence.append(_require("applicability", f"提供允许校核「{field}」的通用／产品列或项目约定，核定原表标记 {marks}。"))
    elif _NOTE.search(note + status):
        condition = "；".join(value for value in (note, status) if value)
        evidence.append(_require("applicability", f"用独立的工程配置、设计记录或装配事实核定「{field}」的前置条件（{condition}）。"))
    if "多轴" in reason or re.search(r"[×／/…～]", field):
        evidence.append(_require("field-layout", f"核定「{field}」涉及的子字段、各轴的次序、对应单位和分隔方式。"))
    return evidence


def deferred_proof(entry, row, source, reason, known_station, components):
    owner, label, key, marks, description, workbook_ref, _, note, status = (
        str(value or "").strip() for value in row[1:10]
    )
    heading, separator, field = label.partition("／")
    if not separator:
        field, heading = label, ""
    section_match = re.search(r"部件技术属性|工程属性|技术属性", note)
    section = section_match[0] if section_match else ""
    field_id = f"{field}（{key}）" if key else field
    review = _source_need(reason, label, key, marks, source["sourceMatch"])
    required = [review] if review else []
    type_id = entry["attribute"]["splitKey"]
    if entry["discipline"] == "substation" and type_id not in known_station:
        required.append(_require("type-binding", f"分册索引 {type_id} 缺少可分派的 SDK 标准类型。核定「{entry['entity']}」对应的原始 DEV 类型或 IFC 实体及区分同类子型的来源属性，再绑定工程对象。"))
    if section == "部件技术属性" and heading and heading not in components:
        mapped = PART_CLASSES.get(heading.removesuffix("（如有）"))
        if mapped:
            terms = "、".join("equipment:" + t for t in mapped[0])
            required.append(_require("component-binding", f"「{heading}」可按 {terms} 识别。提供成员角色、直接父属 {type_id} 的确认记录及该部件自己的「{field}」。"))
        else:
            required.append(_require("component-binding", f"为「{heading}」核定部件类型或同类设备的标准类型，提供该 occurrence 到父对象 {type_id} 的装配边和部件自己的「{field}」。"))
    elif section != "部件技术属性" and heading and entry["discipline"] == "substation":
        required.append(_require("subtype-binding", f"提供独立分类或设计记录，证明 {type_id} 的具体实例属于原表「{heading}」分组，并将「{field}」绑定到该实例。"))
    clause = description.partition("说明：")[2]
    if clause and re.search(r"若|如果|如有|条件|自动计算|根据|仅当", clause):
        required.append(_require("field-condition", f"提供用于选择「{field}」取值或填写条件的对象事实，核对原表说明「{clause}」。"))
    if reason.startswith("线路模板、实例"):
        kind = "实例 CBM 的工程属性" if "工程信息" in owner or "表 B.65" in workbook_ref else "经实际引用的 DEV 模板属性"
        required.append(_require("carrier-binding", f"为 {entry['entity']} 的 {field_id} 提供{kind}、唯一的安装或模板身份，以及该引用范围的读取状态。"))
    if not marks or "类型=" not in marks:
        required.append(_require("rule-split", "先核定该行是否是对象范围或共用条款说明，再定位适用子表和有独立字段的原始数据行。"))
    else:
        required.append(_require("model-source", _carrier(entry, owner.split("｜")[-1], section, field_id, heading)))
        required.extend(_condition_needs(entry, reason, field, marks, description, note, status))
    return {
        "field": label,
        "fieldKey": key,
        "modelScope": owner,
        "sourceRef": source["sourceRef"],
        "pdfPages": source["pdfPages"],
        "sourceMatch": source["sourceMatch"],
        "sourceDecision": source["decision"],
        "workbookRef": workbook_ref,
        "fieldContract": marks,
        "description": description,
        "scopeNote": note,
        "primaryBlocker": primary_blocker(reason, required),
        "requiredEvidence": required,
    }


def primary_blocker(reason, evidence):
    kinds = {e["kind"] for e in evidence}
    if reason.startswith(("表 B.18", "同一类型")):
        return "conflicting-definition"
    if "source" in kinds:
        return "standard-cell"
    for kind in ("type-binding", "component-binding", "subtype-binding", "carrier-binding", "derived-origin", "field-condition",
                 "value-contract", "applicability", "target", "field-layout", "rule-split"):
        if kind in kinds:
            return kind
    return "model-source"
