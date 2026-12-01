export function isPatrolRailing(type: string, label: string) {
  return (
    type === "IFCRAILING" ||
    (type === "IFCBUILDINGELEMENTPROXY" &&
      /栏杆|扶手|PBStructRailing|\brailing\b/i.test(label))
  );
}

/** Roles used by the GIM Blender IFC navigation bake. Visual geometry stays in the scene. */
export function ifcWalkRole(type: string, label: string) {
  if (
    /^IFC(?:WALL|CURTAINWALL|COLUMN|BEAM|RAILING|DOOR|WINDOW|GATE)/.test(type)
  )
    return "solid";
  if (/^IFCSTAIR(?:FLIGHT)?$/.test(type)) return "stairs";
  if (
    /^IFC(?:SLAB|COVERING|ROOF|LANDING|RAMP(?:FLIGHT)?|GEOGRAPHICELEMENT)$/.test(
      type,
    )
  )
    return "floor";
  if (/^IFC(?:ROAD|PAVEMENT|SITE)$/.test(type)) return "road";
  if (type !== "IFCBUILDINGELEMENTPROXY") return "decoration";
  if (/门洞|门框|柜门|箱门|\b(?:cabinet|opening|frame)\b/i.test(label))
    return "decoration";
  if (isPatrolRailing(type, label)) return "solid";
  if (
    /建筑墙|防爆墙|防火墙|百叶墙|围护墙|幕墙|楼梯间墙|建筑柱|建筑梁|建筑窗|设备基础|PBStruct(?:Wall|Beam|Column)|\b(?:wall|column|beam|window)\b/i.test(
      label,
    )
  )
    return "solid";
  if (
    /建筑楼梯|建筑台阶|(?:楼梯|台阶|踏步)(?=\s|$|[（(#_:\-]|\d)|PBStructStair|\bstair/i.test(
      label,
    )
  )
    return "stairs";
  if (
    /建筑楼板|建筑地板|平台|屋面|屋顶|坡道|PBStruct(?:Slab|Roof)|\b(?:slab|floor|landing|roof|ramp)\b/i.test(
      label,
    )
  )
    return "floor";
  if (
    /^(?:道路|站内道路|站区道路|路面|广场|场坪|站区地面|室外地面|地坪|建筑地坪|road|pavement|site ground)(?:[:：_\s（(]|$)/i.test(
      label,
    )
  )
    return "road";
  if (
    /^(?:电缆沟(?:盖板|弯头)?|(?:单篦|双篦)?雨水口|井盖|化粪池)(?:[:：_\s（(\-]|$)/.test(
      label,
    )
  )
    return "ground-fitting";
  return "decoration";
}
