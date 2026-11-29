import { classifyCrossing } from "./crossingClassification.js";
import {
  entity,
  pathKey,
  pick,
  type ProjectSources,
} from "./projectSources.js";
import type { GimGraphNode } from "./gimGraphTypes.js";
import type { BusinessObject, ObjectKind } from "./domain.js";

export function lineSourceId(kind: ObjectKind | "wire", path: string) {
  return kind + ":" + pathKey(path);
}
export function isTowerGroup(n: GimGraphNode) {
  return (
    entity(n) === "F4SYSTEM" && n.rawProps.GROUPTYPE?.toUpperCase() === "TOWER"
  );
}
export function identifyCrossing(
  n: GimGraphNode,
  attrs: BusinessObject["attributes"],
) {
  const own = new Set(n.refs.famFiles.map(pathKey));
  return classifyCrossing(attrs.filter((a) => own.has(pathKey(a.source))));
}
export function identifyTower(
  n: GimGraphNode,
  { cache, resolveNode, evidence }: ProjectSources,
  attrs: BusinessObject["attributes"],
  refs?: string[],
) {
  const devices = n.children.filter((c) => entity(c) === "TOWER_DEVICE");
  const towerRefs = new Set(
    Object.entries(n.rawProps)
      .filter(([key]) => /^TOWER\d+$/.test(key))
      .map(([, ref]) => resolveNode(ref, n.path)?.path)
      .filter(Boolean),
  );
  for (const c of devices) {
    const ev = evidence(c);
    refs?.push(...ev.refs);
    const isTower = towerRefs.size
      ? towerRefs.has(c.path)
      : ev.attrs.some(
          (a) => a.key === "DEVICETYPE" && a.value.toUpperCase() === "TOWER",
        ) ||
        ev.mods.some((p) =>
          /^\uFEFF?\s*HNum\s*,/im.test(cache.getText(p) ?? ""),
        );
    if (isTower) attrs.push(...ev.attrs);
  }
  const name =
    pick(attrs, ["TOWERNUMBER", "TOWERNO", "杆塔编号", "塔号", "NAME"]) ??
    n.name;
  return { devices, name };
}

export function identifyLineSources(sources: ProjectSources) {
  const objects = [],
    rawWires = [];
  let crossOrdinal = 0;
  for (const n of sources.nodes) {
    if (isTowerGroup(n)) {
      const ev = sources.evidence(n);
      const { name } = identifyTower(n, sources, [...ev.attrs]);
      objects.push({
        kind: "tower",
        id: lineSourceId("tower", n.path),
        name,
        sourcePath: n.path,
      });
    } else if (entity(n) === "CROSS") {
      const crossing = identifyCrossing(n, sources.evidence(n).attrs);
      crossOrdinal++;
      objects.push({
        kind: "cross",
        id: lineSourceId("cross", n.path),
        name: crossing.name ?? crossing.label + " " + crossOrdinal,
        sourcePath: n.path,
        crossing: { kind: crossing.kind, status: crossing.status },
      });
    } else if (entity(n) === "WIRE") {
      rawWires.push({ id: lineSourceId("wire", n.path), sourcePath: n.path });
    }
  }
  return { objects, rawWires };
}
