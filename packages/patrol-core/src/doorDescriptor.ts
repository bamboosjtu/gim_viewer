import { Vector3 } from "three";
import {
  buildDoorPreview,
  buildGatePreview,
  proxyDoorLabel,
} from "./doorPreview.js";
import type { PatrolDoorMesh } from "./doorMesh.js";
import type { MappedDoorLeaf } from "./mappedDoorLeaves.js";
import { mappedDoorLeaves } from "./mappedDoorLeaves.js";
import type { DoorMotionDescriptor } from "./doorMotion.js";
import { partitionDoorParts } from "./doorPartition.js";
export interface DoorDescriptor {
  schemaVersion: 1;
  expressId: number;
  globalId: string;
  ifcType: string;
  label: string;
  status: "recognized" | "operable" | "rejected";
  reason: string;
  staticParts: number[];
  leaves: {
    parts: number[];
    selectors: {
      partIndex: number;
      geometryId?: number;
      triangles?: number[];
    }[];
    rgba: number[][];
    motion: DoorMotionDescriptor;
  }[];
}
interface DoorCandidate<T extends PatrolDoorMesh> {
  descriptor: DoorDescriptor;
  mesh?: T;
  leaves?: MappedDoorLeaf[];
  allPartsMovable?: boolean;
}

export function inspectDoorCandidate<T extends PatrolDoorMesh>(
  type: string,
  label: string,
  id: number,
  guid: string,
  read: () => T,
  fileCenter = new Vector3(),
  objectType = "",
): DoorCandidate<T> | undefined {
  const ordinary =
    /^IFCDOOR(?:STANDARDCASE)?$/.test(type) ||
    (type === "IFCBUILDINGELEMENTPROXY" &&
      proxyDoorLabel((label + " " + objectType).trim()));
  const gate = type === "IFCBUILDINGELEMENTPROXY" && label.includes("平开大门");
  const composite =
    /防爆墙|百叶(?:墙|围护)|幕墙/.test(label) &&
    /^IFC(?:WALL(?:STANDARDCASE)?|CURTAINWALL|BUILDINGELEMENTPROXY)$/.test(
      type,
    );
  if (
    !ordinary &&
    !gate &&
    !composite &&
    !/门洞|门框|柜门|箱门|门柱/.test(label)
  )
    return;
  const descriptor: DoorDescriptor = {
    schemaVersion: 1,
    expressId: id,
    globalId: guid,
    ifcType: type,
    label,
    status: "rejected",
    reason: "非可动建筑门扇",
    leaves: [],
    staticParts: [],
  };
  if (!ordinary && !gate && !composite) return { descriptor };
  descriptor.status = "recognized";
  descriptor.reason = "缺少可独立分离的门板或可靠运动依据";
  try {
    let mesh = read();
    let leaves: MappedDoorLeaf[];
    if (ordinary || gate) {
      const preview = gate
        ? buildGatePreview(mesh)
        : buildDoorPreview(mesh, label, fileCenter);
      if (!preview) {
        descriptor.status = "rejected";
        descriptor.reason = "代理门尺寸不符";
        return { descriptor };
      }
      ({ mesh, leaves } = preview);
    } else leaves = mappedDoorLeaves(mesh.parts);
    if (composite && !leaves.length) {
      const split = partitionDoorParts(mesh.parts);
      const found = mappedDoorLeaves(split);
      if (found.length) {
        mesh = { ...mesh, parts: split };
        leaves = found;
      }
    }
    return describeLeaves(descriptor, mesh, leaves, ordinary);
  } catch {
    descriptor.reason = "门候选几何读取失败";
    return { descriptor };
  }
}

function describeLeaves<T extends PatrolDoorMesh>(
  descriptor: DoorDescriptor,
  mesh: T,
  leaves: MappedDoorLeaf[],
  ordinary: boolean,
) {
  const all = mesh.parts.map((_, i) => i);
  const used = new Set(leaves.flatMap((l) => l.parts));
  descriptor.staticParts = all.filter((i) => !used.has(i));
  if (!leaves.length) return { descriptor };
  descriptor.leaves = leaves.map((l) => ({
    parts: l.parts,
    motion: l.motion,
    selectors: l.parts.map((i) => ({
      partIndex: mesh.parts[i].sourcePartIndex ?? i,
      geometryId: mesh.parts[i].geometryId,
      triangles: mesh.parts[i].sourceTriangles,
    })),
    rgba: l.parts.map((i) => mesh.parts[i].color),
  }));
  descriptor.status = "operable";
  descriptor.reason = ordinary ? "巡视门扇" : "已分离来源门板";
  return {
    descriptor,
    mesh,
    leaves,
    allPartsMovable: used.size === all.length,
  };
}

export function usableDoorDescriptor(
  d: DoorDescriptor | undefined,
): d is DoorDescriptor {
  if (
    !d ||
    d.schemaVersion !== 1 ||
    !Number.isSafeInteger(d.expressId) ||
    typeof d.globalId !== "string" ||
    typeof d.ifcType !== "string" ||
    typeof d.label !== "string" ||
    typeof d.reason !== "string" ||
    !["recognized", "operable", "rejected"].includes(d.status)
  )
    return false;
  const validPart = (v: number) => Number.isSafeInteger(v) && v >= 0;
  if (
    !Array.isArray(d.staticParts) ||
    !d.staticParts.every(validPart) ||
    !Array.isArray(d.leaves)
  )
    return false;
  const seen = new Set(d.staticParts);
  return (
    (d.status === "operable"
      ? d.leaves.length > 0
      : d.leaves.length === 0 || d.status === "recognized") &&
    d.leaves.every((l) => usableLeaf(l, seen, validPart))
  );
}
function usableLeaf(
  l: DoorDescriptor["leaves"][number],
  seen: Set<number>,
  validPart: (v: number) => boolean,
) {
  if (
    !l ||
    !Array.isArray(l.parts) ||
    !l.parts.length ||
    l.selectors?.length !== l.parts.length ||
    l.rgba?.length !== l.parts.length
  )
    return false;
  for (const [i, part] of l.parts.entries()) {
    if (
      !validPart(part) ||
      seen.has(part) ||
      !validPart(l.selectors[i]?.partIndex) ||
      !Array.isArray(l.rgba[i]) ||
      l.rgba[i].length !== 4 ||
      !l.rgba[i].every(Number.isFinite)
    )
      return false;
    seen.add(part);
  }
  const m = l.motion;
  return (
    !!m &&
    [m.hingePosition, m.hingeAxis, m.closedTip].every(
      (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite),
    ) &&
    Number.isFinite(m.radius) &&
    m.radius > 0 &&
    Number.isFinite(m.openAngle) &&
    m.openAngle !== 0 &&
    (m.kind !== "rollup" || (Number.isFinite(m.travel) && m.travel! > 0))
  );
}
