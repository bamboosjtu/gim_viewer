"""Reviewed table headings and applicability of station attribute rows."""


# Each key binds the SDK type to the actual parent heading in the cited table.
# Conditions refer to independent object facts in the delivery profile.
CONSTRUCTION = {
    ("D.2", "site", "场地"): (),
    ("D.4", "stationoutroadways", "道路"): (),
    ("D.6", "stationinroadways", "道路"): (),
    ("D.8", "fences", "围墙"): (),
    ("D.10", "gate", "大门"): (),
    ("D.12", "retainingwall", "挡土墙"): ("slopeOrRetainingWall", "retainingWall"),
    ("D.12", "retainingwall", "边坡"): ("slopeOrRetainingWall", "!retainingWall"),
    ("D.14", "trench", "沟(隧）道"): (),
    ("D.14", "tunnel", "沟(隧）道"): (),
    ("D.18", "door", "门"): ("buildingContext",),
    ("D.18", "window", "窗"): ("buildingContext",),
    ("D.18", "stairs", "楼梯"): ("buildingContext",),
    ("D.18", "foundation", "基础"): ("buildingContext",),
    ("D.18", "beam", "混凝土梁"): ("buildingContext", "steelOrConcreteMember", "!steelMember"),
    ("D.18", "beam", "钢梁"): ("buildingContext", "steelOrConcreteMember", "steelMember"),
    ("D.18", "column", "混凝土柱"): ("buildingContext", "steelOrConcreteMember", "!steelMember"),
    ("D.18", "column", "钢柱"): ("buildingContext", "steelOrConcreteMember", "steelMember"),
    ("D.18", "steelbeam", "钢梁"): ("buildingContext",),
    ("D.18", "steelcolumn", "钢柱"): ("buildingContext",),
    ("D.18", "flooring", "楼板"): ("buildingContext", "floorSlab"),
    ("D.18", "wall", "墙体"): ("buildingContext", "buildingWall"),
    ("D.18", "steelstructure", "屋架"): ("buildingContext", "roofTruss"),
    ("D.18", "structuralmember", "支撑"): ("buildingContext", "structuralBrace"),
    ("D.20", "gantriescomponents", "构架柱"): ("gantryBeamOrColumn", "!gantryBeam"),
    ("D.20", "gantriescomponents", "构架梁"): ("gantryBeamOrColumn", "gantryBeam"),
    ("D.22", "trussescomponents", "支架"): ("wholeSupportAssembly",),
    ("D.24", "equipmentfoundation", "设备基础/搬运轨道基础/水暖设备基础"): (),
    ("D.24", "hydraulicandhvacequipmentfoundation", "设备基础/搬运轨道基础/水暖设备基础"): (),
    ("D.26", "lightingrod", "避雷针/避雷线塔"): (),
    ("D.26", "lightingwiretower", "避雷针/避雷线塔"): (),
    ("D.28", "firewall", "防火墙"): (),
    ("D.30", "oilpool", "水（油）池模型"): (),
    ("D.30", "pool", "水（油）池模型"): (),
}

ARRESTERS = {
    ("equipment:dcarrester", "B.85"): "直流避雷器",
    ("equipment:filterarrester", "B.86"): "直流滤波避雷器",
}

# Table 2 sends parts of an equipment type to the equipment index (table 1).
# Qualifiers such as fast operation and neutral-point service need their own
# object evidence even after the child has a confirmed standard class.
CURRENT_TRANSFORMERS = ("electromagneticta", "electronicta")
EARTHING_SWITCHES = ("acgroundswitch", "dcgroundswitch")
PART_CLASSES = {
    "断路器": (("acporcelaincircuitbreaker", "actankbreaker"), ()),
    "电流互感器": (CURRENT_TRANSFORMERS, ()),
    "常规电流互感器": (("electromagneticta",), ()),
    "电子式电流互感器": (("electronicta",), ()),
    "电压互感器": (("electromagnetictv", "capacitivetv", "electronictv"), ()),
    "避雷器": (("lightningarrester", "dcarrester", "filterarrester"), ()),
    "隔离开关": (("acisolatingswitch", "dcisolatingswitch"), ()),
    "支柱绝缘子": (("acpillarinsulator", "dcpillarinsulator"), ()),
    "快速接地开关": (EARTHING_SWITCHES, ("fastEarthingSwitch",)),
    "检修接地开关": (EARTHING_SWITCHES, ("maintenanceEarthingSwitch",)),
    "串联电抗器": (("oilimmersedreactor", "drytypereactor"), ("seriesReactor",)),
    "快速旁路开关": (("dcbypassswitch",), ("fastBypassSwitch",)),
    "阀避雷器": (("dcarrester",), ("valveArrester",)),
    "零序电流互感器": (CURRENT_TRANSFORMERS, ("zeroSequenceCT",)),
    "中性点CT": (CURRENT_TRANSFORMERS, ("neutralPointCT",)),
}


def station_binding(type_id, table, item, note):
    """Return the verified unqualified field, its physical section and predicates."""
    heading, sep, field = item.partition("／")
    if sep and type_id.startswith("construction:"):
        required = CONSTRUCTION.get((table, type_id.removeprefix("construction:"), heading))
        if required is not None and "空白格" not in note:
            return field, "技术属性", list(required)
    subtype = ARRESTERS.get((type_id, table))
    if subtype and note == "标准合并条目；按实际型式和部件适用。 技术属性；" + subtype:
        if not sep:
            return item, "技术属性", []
    if (table == "C.24" and type_id in {"material:powerbox", "material:lightingbox", "material:maintenancebox"}
            and note == "标准合并条目；按实际型式和部件适用。 技术属性" and not sep):
        return item, "技术属性", []
    if (table == "B.52" and type_id in {"equipment:arcextinguishingcoil", "equipment:groundtransformer"}
            and note == "标准合并条目；按实际型式和部件适用。整套装置要求不套到单独部件。 技术属性" and not sep):
        return item, "技术属性", ["completeArcSuppressionAssembly"]
    if table == "C.22" and type_id == "material:terminalbox" and note.startswith("技术属性 独立材料端子箱"):
        return item, "技术属性", []
    if type_id.startswith("equipment:") and table == "3":
        independent = "须确认是独立设备实例且所引表适用" in note
        conditions = ["independentEquipment"] if independent else []
        if item == "极性" and "仅直流设备" in note:
            return item, "工程属性", conditions
        if independent and item in {"工程中名称", "建设期次", "调度编码", "实物ID"}:
            return item, "工程属性", conditions
    return None
