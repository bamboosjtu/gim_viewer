"""Reviewed table headings and applicability of station attribute rows."""


# Each key binds the SDK type to the actual parent heading in the cited table.
# Conditions refer to independent object facts in the delivery profile.
CONSTRUCTION = {
    ("D.2", "site", "场地"): (),
    ("D.4", "stationoutroadways", "道路"): (),
    ("D.6", "stationinroadways", "道路"): (),
    ("D.8", "fences", "围墙"): (),
    ("D.10", "gate", "大门"): (),
    ("D.14", "trench", "沟(隧）道"): (),
    ("D.14", "tunnel", "沟(隧）道"): (),
    ("D.18", "door", "门"): ("buildingContext",),
    ("D.18", "window", "窗"): ("buildingContext",),
    ("D.18", "stairs", "楼梯"): ("buildingContext",),
    ("D.18", "foundation", "基础"): ("buildingContext",),
    ("D.18", "steelbeam", "钢梁"): ("buildingContext",),
    ("D.18", "steelcolumn", "钢柱"): ("buildingContext",),
    ("D.18", "flooring", "楼板"): ("buildingContext", "floorSlab"),
    ("D.18", "wall", "墙体"): ("buildingContext", "buildingWall"),
    ("D.18", "steelstructure", "屋架"): ("buildingContext", "roofTruss"),
    ("D.18", "structuralmember", "支撑"): ("buildingContext", "structuralBrace"),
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
    if type_id.startswith("equipment:") and table == "3":
        independent = "须确认是独立设备实例且所引表适用" in note
        conditions = ["independentEquipment"] if independent else []
        if item == "极性" and "仅直流设备" in note:
            return item, "工程属性", conditions
        if independent and item in {"工程中名称", "建设期次", "调度编码", "实物ID"}:
            return item, "工程属性", conditions
    return None
