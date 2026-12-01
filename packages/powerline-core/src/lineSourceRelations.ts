import type { GimGraphNode } from "./gimGraphTypes.js";
import { resolvedNodeReference } from "./lineSourceBindings.js";

export type TowerMemberRole = "tower" | "base" | "string";
interface TowerMember {
  field: string;
  index: number;
  role: TowerMemberRole;
  node?: GimGraphNode;
  ambiguous?: boolean;
}
const memberSlot = /^(TOWER|BASE|STRING)(\d+)(\.BASE|\.STRING)?$/i;
/** Resolve only confirmed direct children. An unresolved archive-wide reference stays unresolved. */
export function lineChildLookup(parent: GimGraphNode) {
  const children = new Map(parent.children.map((child) => [child.path, child]));
  const resolve = resolvedNodeReference(parent, [...children.keys()]);
  return (ref: string) => children.get(resolve(ref) ?? "");
}

/** Roles come from the declaring slots. BASE0.BASE and BASE0 name the same slot. */
export function towerMemberSlots(parent: GimGraphNode): TowerMember[] {
  const childFor = lineChildLookup(parent);
  const slots = new Map<string, TowerMember>();
  for (const field of new Set([
    ...Object.keys(parent.rawProps),
    ...Object.keys(parent.refs.rawRefs),
  ])) {
    const m = memberSlot.exec(field);
    if (!m) continue;
    const role = m[1].toLowerCase() as TowerMemberRole;
    if (
      role === "string"
        ? m[3] !== ".STRING"
        : m[3] && !(role === "base" && m[3] === ".BASE")
    )
      continue;
    const values = parent.refs.rawRefs[field] ?? [parent.rawProps[field]];
    const ref = values.length === 1 && values[0];
    const node = ref ? childFor(ref) : undefined,
      index = Number(m[2]),
      slot = role + index;
    const previous = slots.get(slot);
    slots.set(slot, {
      field,
      index,
      role,
      node: previous && previous.node !== node ? undefined : node,
    });
  }
  const ordered = [...slots.values()].sort((a, b) => a.index - b.index);
  const roles = new Map<GimGraphNode, TowerMemberRole>();
  const ambiguous = new Set<GimGraphNode>();
  for (const slot of ordered) {
    if (!slot.node) continue;
    const previous = roles.get(slot.node);
    if (previous && previous !== slot.role) ambiguous.add(slot.node);
    roles.set(slot.node, slot.role);
  }
  return ordered.map((s) =>
    s.node && ambiguous.has(s.node) ? { ...s, ambiguous: true } : s,
  );
}

export function towerSourceMembers(
  node: GimGraphNode,
  modelType: (child: GimGraphNode) => string,
  slots = towerMemberSlots(node),
) {
  const roles = new Map(
    slots
      .filter((s) => s.node)
      .map((s) => [s.node!, s.ambiguous ? "ambiguous" : s.role]),
  );
  // An unresolved explicit tower slot must never fall back to another child.
  const explicit =
    slots.some((s) => s.role === "tower") ||
    Number(node.rawProps["TOWERS.NUM"]) > 0;
  return node.children.filter((child) => {
    if (child.entityName.trim().toUpperCase() !== "TOWER_DEVICE") return false;
    const role = roles.get(child);
    if (role && role !== "tower") return false;
    if (!role && explicit) return false;
    const type = modelType(child);
    return type === "TOWER" || (role === "tower" && !type);
  });
}
