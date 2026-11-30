import type { ObjectFineResult } from '../ifcObjectFineData.js';
import type { MappedDoorLeaf } from './mappedDoorLeaves.js';
import { canInspectDoorPanels, mappedDoorLeaves } from './mappedDoorLeaves.js';
import type { DoorMotionDescriptor } from './doorMotion.js';
import { partitionDoorParts } from './doorPartition.js';
export interface DoorDescriptor {
  schemaVersion: 1;
  expressId: number;
  globalId: string;
  ifcType: string;
  label: string;
  status: 'recognized' | 'operable' | 'rejected';
  reason: string;
  staticParts: number[];
  leaves: {
    parts: number[];
    selectors: { partIndex: number; geometryId?: number; triangles?: number[] }[];
    rgba: number[][];
    motion: DoorMotionDescriptor;
  }[];
}
// Blender's Offline scene paints generic IFC doors with the same three source materials.
const DOOR_PAINT = [198 / 255, 198 / 255, 190 / 255, 1];
const DOOR_WOOD = [92 / 255, 55 / 255, 30 / 255, 1];
const DOOR_METAL = [118 / 255, 124 / 255, 128 / 255, 1];
export function doorPaintColor(label: string): number[] {
  if (/卷帘|roll[ -]?(?:up|ing)|shutter/i.test(label)) return DOOR_METAL;
  if (/木|wood/i.test(label)) return DOOR_WOOD;
  return DOOR_PAINT;
}
function paintDoorMesh(mesh: ObjectFineResult, label: string, used: ReadonlySet<number>) {
  const leaf = doorPaintColor(label);
  // Authored panel colours are source facts and stay verbatim (the source-panel
  // regression covers this). Only the neutral/white door material is replaced.
  const authored = (color: number[]) =>
    color[3] > 0.5 && color.slice(0, 3).some((channel) => channel < 0.9);
  return {
    ...mesh,
    parts: mesh.parts.map((part, i) => ({
      ...part,
      color:
        used.has(i) && authored(part.color)
          ? [...part.color]
          : used.has(i)
            ? [...leaf]
            : [...DOOR_PAINT],
    })),
  };
}
export function inspectDoorCandidate(
  type: string,
  label: string,
  id: number,
  guid: string,
  read: () => ObjectFineResult,
  explicit?: DoorMotionDescriptor,
) {
  if (
    !explicit &&
    !canInspectDoorPanels(type, label) &&
    !/^(?:IFCDOOR(?:STANDARDCASE)?|IFCGATE)$/.test(type) &&
    !/门洞|门框|柜门|箱门|门柱/.test(label)
  )
    return;
  const descriptor: DoorDescriptor = {
    schemaVersion: 1,
    expressId: id,
    globalId: guid,
    ifcType: type,
    label,
    status: 'rejected',
    reason: '非可动建筑门扇',
    leaves: [],
    staticParts: [],
  };
  if (!explicit && !canInspectDoorPanels(type, label)) return { descriptor };
  descriptor.status = 'recognized';
  descriptor.reason = '缺少可独立分离的门板或可靠运动依据';
  try {
    let mesh = read();
    let leaves: MappedDoorLeaf[] = explicit ? [] : mappedDoorLeaves(type, label, mesh.parts);
    if (!explicit && !leaves.length && /防爆墙|百叶(?:墙|围护)|幕墙/.test(label)) {
      const split = partitionDoorParts(mesh.parts);
      const found = mappedDoorLeaves(type, label, split);
      if (found.length) {
        mesh = { ...mesh, parts: split };
        leaves = found;
      }
    }
    const all = mesh.parts.map((_, i) => i);
    const moving = explicit ? [{ parts: all, motion: explicit }] : leaves;
    const used = new Set(moving.flatMap((l) => l.parts));
    descriptor.staticParts = all.filter((i) => !used.has(i));
    if (!moving.length) return { descriptor };
    // Generic IFC doors have no authored leaf material in Blender's pipeline; it paints
    // leaves by door kind and keeps the frame light. Tint the shared source mesh so both
    // the visual group and the patrol descriptor use the same colour.
    if (!explicit && /^IFCDOOR/.test(type)) {
      mesh = paintDoorMesh(mesh, label, used);
    }
    descriptor.leaves = moving.map((l) => ({
      parts: l.parts,
      motion: l.motion,
      selectors: l.parts.map((i) => ({
        partIndex: mesh.parts[i].sourcePartIndex ?? i,
        geometryId: mesh.parts[i].geometryId,
        triangles: mesh.parts[i].sourceTriangles,
      })),
      rgba: l.parts.map((i) => mesh.parts[i].color),
    }));
    descriptor.status = 'operable';
    descriptor.reason = explicit ? '来源开启弧' : '已分离来源门板';
    return { descriptor, mesh, leaves, allPartsMovable: used.size === all.length && !explicit };
  } catch {
    descriptor.reason = '门候选几何读取失败';
    return { descriptor };
  }
}

export function usableDoorDescriptor(d: DoorDescriptor | undefined): d is DoorDescriptor {
  if (
    !d ||
    d.schemaVersion !== 1 ||
    !Number.isSafeInteger(d.expressId) ||
    typeof d.globalId !== 'string' ||
    typeof d.ifcType !== 'string' ||
    typeof d.label !== 'string' ||
    typeof d.reason !== 'string' ||
    !['recognized', 'operable', 'rejected'].includes(d.status)
  )
    return false;
  const validPart = (v: number) => Number.isSafeInteger(v) && v >= 0;
  if (!Array.isArray(d.staticParts) || !d.staticParts.every(validPart) || !Array.isArray(d.leaves))
    return false;
  const seen = new Set(d.staticParts);
  return (
    (d.status === 'operable'
      ? d.leaves.length > 0
      : d.leaves.length === 0 || d.status === 'recognized') &&
    d.leaves.every((l) => usableLeaf(l, seen, validPart))
  );
}
function usableLeaf(
  l: DoorDescriptor['leaves'][number],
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
    (m.kind !== 'rollup' || (Number.isFinite(m.travel) && m.travel! > 0))
  );
}
