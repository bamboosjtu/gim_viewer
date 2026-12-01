import type { GimGraphNode } from "./gimGraphTypes.js";
import { isTowerGroup, lineSourceId } from "./entityIdentity.js";
import { pathKey } from "./projectSources.js";
import type { InventoryRows } from "./lineInventoryRows.js";
import type { LineInventoryReader } from "./lineInventorySources.js";

const structure =
  /^(?:SUBSYSTEM\d*|SECTION\d+|STRAINSECTION\d+|GROUP\d+|TOWER\d+|BASE\d+(?:\.BASE)?|STRING\d+\.STRING|SUBDEVICE\d+)$/i;
const counts = [
  ["TOWERS.NUM", /^TOWER(\d+)$/],
  ["BASES.NUM", /^BASE(\d+)(?:\.BASE)?$/],
  ["STRINGS.NUM", /^STRING(\d+)\.STRING$/],
  ["SUBDEVICES.NUM", /^SUBDEVICE(\d+)$/],
  ["GROUPS.NUM", /^GROUP(\d+)$/],
  ["SECTIONS.NUM", /^SECTION(\d+)$/],
  ["STRAINSECTIONS.NUM", /^STRAINSECTION(\d+)$/],
  ["SUBSYSTEMS.NUM", /^SUBSYSTEM(\d+)$/],
] as const;

function countsMatch(node: GimGraphNode, field: string, pattern: RegExp) {
  const count = Number(node.rawProps[field]);
  const indices = new Set<number>();
  for (const [key, value] of Object.entries(node.rawProps)) {
    const match = pattern.exec(key);
    if (match && value.trim()) indices.add(Number(match[1]));
  }
  // SUBSYSTEM is a repeatable list even without numbered slots.
  if (
    field === "SUBSYSTEMS.NUM" &&
    !indices.size &&
    node.refs.rawRefs.SUBSYSTEM
  )
    return count === node.refs.rawRefs.SUBSYSTEM.length;
  return (
    Number.isSafeInteger(count) &&
    count === indices.size &&
    [...indices].every((i) => i < count)
  );
}

export function inventoryCoverage(
  node: GimGraphNode,
  resolve: LineInventoryReader["resolve"],
  rows: InventoryRows,
) {
  const children = new Set(node.children.map((c) => pathKey(c.path)));
  const gap = (field: string, reason: string) => {
    rows.gap(node.path, field, reason);
    if (isTowerGroup(node) && /^TOWER(?:S\.NUM|\d+)$/.test(field))
      rows.blockedEntityIds.add(lineSourceId("tower", node.path));
  };
  for (const [field, refs] of Object.entries(node.refs.rawRefs)) {
    if (
      structure.test(field) &&
      refs.some((ref) => !children.has(pathKey(resolve(ref, node.path) ?? "")))
    )
      gap(field, "结构引用缺失、歧义或形成循环");
  }
  for (const diagnostic of node.sourceDiagnostics ?? []) {
    if (
      structure.test(diagnostic.field) ||
      /^(ENTITYNAME|GROUPTYPE|WIRETYPE|.*S\.NUM)$/.test(diagnostic.field)
    )
      gap(diagnostic.field, "结构或类型声明冲突");
  }
  for (const [field, pattern] of counts) {
    if (node.rawProps[field] && !countsMatch(node, field, pattern))
      gap(field, "数量与已声明的结构槽位不一致");
  }
  if (
    node.entityName.toUpperCase() === "F4SYSTEM" &&
    !["TOWER", "WIRE", "CROSS"].includes(
      node.rawProps.GROUPTYPE?.trim().toUpperCase(),
    )
  )
    gap("GROUPTYPE", "设备组类型未确认");
  if (!node.entityName && !children.size && !Object.keys(node.rawProps).length)
    gap("CBM", "工程结构声明为空");
}
