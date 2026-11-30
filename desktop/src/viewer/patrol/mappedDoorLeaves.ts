import { Box3, Matrix4, Triangle, Vector3 } from 'three';
import type { ObjectFinePart } from '../ifcObjectFineData.js';
import type { DoorMotionDescriptor } from './doorMotion.js';

export interface MappedDoorLeaf {
  parts: number[];
  bounds: number[];
  motion: DoorMotionDescriptor;
}
const zUp = new Matrix4().makeRotationX(Math.PI / 2);
function partShape(part: ObjectFinePart, index: number) {
  const transform = zUp.clone().multiply(new Matrix4().fromArray(part.matrix)),
    box = new Box3(),
    vertices: Vector3[] = [];
  for (let i = 0; i < part.vertices.length; i += 6) {
    const p = new Vector3().fromArray(part.vertices, i).applyMatrix4(transform);
    vertices.push(p);
    box.expandByPoint(p);
  }
  const center = box.getCenter(new Vector3()),
    size = box.getSize(new Vector3());
  return { index, box, center, size, vertices, indices: part.indices };
}
type Shape = ReturnType<typeof partShape>;
function panel(shape: Shape) {
  const { vertices, box, indices } = shape;
  if (box.isEmpty() || shape.size.z < 1.6 || shape.size.z > 6) return;
  const axis = new Vector3();
  // Choose the longest horizontal mesh edge as panel width (a diagonal includes its thickness).
  let longest = 0;
  for (let i = 0; i < indices.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const a = vertices[indices[i + k]],
        b = vertices[indices[i + ((k + 1) % 3)]];
      if (Math.abs(a.z - b.z) > 0.002) continue;
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      if (length > longest) {
        longest = length;
        axis.subVectors(b, a).setZ(0).normalize();
      }
    }
  }
  const across = new Vector3(-axis.y, axis.x, 0);
  let min = Infinity,
    max = -Infinity,
    t0 = Infinity,
    t1 = -Infinity;
  for (const v of vertices) {
    const u = v.dot(axis),
      t = v.dot(across);
    min = Math.min(min, u);
    max = Math.max(max, u);
    t0 = Math.min(t0, t);
    t1 = Math.max(t1, t);
  }
  const width = max - min,
    thickness = t1 - t0;
  if (width < 0.55 || width > 6 || thickness < 0.005 || thickness > Math.min(0.25, width * 0.25))
    return;
  // A closed panel covers its centre. Keep hollow jambs and frames in the static collision mesh.
  const targets = [0.25, 0.5, 0.75].flatMap((u) =>
    [0.3, 0.7].map((z) => new Vector3(min + width * u, box.min.z + shape.size.z * z, 0)),
  );
  const projected = (v: Vector3) => new Vector3(v.dot(axis), v.z, 0);
  const triangles: Triangle[] = [];
  for (let i = 0; i < indices.length; i += 3) {
    const tri = new Triangle(
      projected(vertices[indices[i]]),
      projected(vertices[indices[i + 1]]),
      projected(vertices[indices[i + 2]]),
    );
    if (tri.getArea() > 1e-6) triangles.push(tri);
  }
  if (!targets.every((p) => triangles.some((t) => t.containsPoint(p)))) return;
  const end = (u: number) =>
    axis
      .clone()
      .multiplyScalar(u)
      .addScaledVector(across, (t0 + t1) / 2)
      .setZ(box.min.z);
  return { shape, width, left: end(min), right: end(max) };
}
export function canInspectDoorPanels(type: string, label: string) {
  // Blender splits a composite barrier before applying the opening-name rejection, so
  // "防爆墙门洞" stays a door host while a proxy "门框" does not become a door.
  if (/防爆墙|百叶(?:墙|围护)|幕墙/.test(label))
    return /^IFC(?:WALL(?:STANDARDCASE)?|CURTAINWALL|BUILDINGELEMENTPROXY)$/.test(type);
  if (/(?:门洞|门框|柜门|箱门)|cabinet|door[ _]?(?:frame|opening)|门[柱杆]|矩形柱/i.test(label))
    return false;
  if (/^IFC(?:DOOR(?:STANDARDCASE)?|GATE)$/.test(type)) return true;
  return (
    type === 'IFCBUILDINGELEMENTPROXY' &&
    /建筑门定位|建筑门|防火门|钢门|木门|金属门|卷帘门|平开门|平开大门|检修门|大门|PBArchDoor|^门$|\b(?:door|swing gate)\b/i.test(
      label,
    )
  );
}
/** Resolve only a separately identifiable panel of this product. The swing is a browsing approximation. */
export function mappedDoorLeaves(
  type: string,
  label: string,
  parts: readonly ObjectFinePart[],
): MappedDoorLeaf[] {
  const gate = /平开大门|swing gate/i.test(label);
  if (!canInspectDoorPanels(type, label)) return [];
  const shapes = parts.map(partShape);
  if (/卷帘|roll[ -]?(?:up|ing)|shutter/i.test(label)) return rollupLeaves(shapes, parts);
  const candidates = shapes.map(panel).filter((p) => p !== undefined);
  const composite = /防爆墙|百叶(?:墙|围护)|幕墙/.test(label);
  if (composite) return framedLeaves(shapes, candidates, parts);

  // Rebated frames can have broad face plates. A door panel lies between the larger trim faces.
  const panels = gate
    ? candidates
    : candidates.filter(
        (p) =>
          !candidates.some(
            (q) => q !== p && q.width < p.width - 0.04 && q.shape.size.z < p.shape.size.z - 0.025,
          ),
      );

  if (!panels.length || panels.length > 2) return [];
  if (panels.length === 2) {
    const [a, b] = panels,
      along = a.right.clone().sub(a.left).normalize(),
      alongB = b.right.clone().sub(b.left).normalize();
    if (
      Math.abs(along.dot(alongB)) < 0.99 ||
      Math.abs(a.shape.box.min.z - b.shape.box.min.z) > 0.04 ||
      Math.abs(a.shape.size.z - b.shape.size.z) > 0.08
    )
      return [];
  }
  return hingedLeaves(panels, shapes, parts, gate);
}

function hingedLeaves(
  panels: Panel[],
  shapes: Shape[],
  parts: readonly ObjectFinePart[],
  gate: boolean,
) {
  const result: MappedDoorLeaf[] = [];
  for (const p of panels) {
    const others = shapes.filter(
      (s) =>
        s !== p.shape &&
        s.size.z < 0.4 &&
        s.size.x < 0.45 &&
        s.size.y < 0.45 &&
        s.center.z > p.shape.box.min.z + 0.35 &&
        s.center.z < p.shape.box.max.z - 0.15 &&
        p.shape.box.distanceToPoint(s.center) < 0.18 &&
        panels.every(
          (q) =>
            q === p ||
            p.shape.center.distanceToSquared(s.center) < q.shape.center.distanceToSquared(s.center),
        ),
    );
    const peer = panels.find((q) => q !== p);
    const reference = peer?.shape.center ?? others[0]?.center;
    if (!reference) {
      const framed = framedLeaves(shapes, panels, parts);
      return framed;
    }
    const hinge =
        p.left.distanceToSquared(reference) > p.right.distanceToSquared(reference)
          ? p.left
          : p.right,
      tip = hinge === p.left ? p.right : p.left;
    if (peer && Math.min(peer.left.distanceTo(tip), peer.right.distanceTo(tip)) > 0.18) return [];
    const box = p.shape.box.clone();
    for (const s of others) box.union(s.box);
    result.push({
      parts: [p.shape.index, ...others.map((s) => s.index)],
      bounds: [...box.min.toArray(), ...box.max.toArray()],
      motion: {
        sourceId: '',
        leafRepresentationId: String(parts[p.shape.index].geometryId ?? p.shape.index),
        hingePosition: hinge.toArray(),
        closedTip: tip.toArray(),
        hingeAxis: [0, 0, 1],
        radius: p.width,
        closedAngle: 0,
        openAngle: Math.PI / 2,
        evidence: [
          'same-product-panel',
          gate && peer ? 'paired-swing-gate' : peer ? 'paired-swing-door' : 'latch-opposite-edge',
          'preview-swing',
        ],
      },
    });
  }
  return result;
}

type Panel = NonNullable<ReturnType<typeof panel>>;

function framedLeaves(shapes: Shape[], panels: Panel[], parts: readonly ObjectFinePart[]) {
  const leaves: MappedDoorLeaf[] = [];
  const claimed = new Set<number>();
  for (const frame of shapes) {
    const axis = frame.size.x > frame.size.y ? 'x' : 'y';
    const width = frame.size[axis];
    if (
      width < 0.6 ||
      width > 4 ||
      frame.size.z < 1.65 ||
      frame.size.z > 4 ||
      Math.min(frame.size.x, frame.size.y) > 0.65
    )
      continue;
    const inside = panels.filter(
      (p) =>
        p.shape !== frame &&
        !claimed.has(p.shape.index) &&
        frame.box.clone().expandByScalar(0.003).containsBox(p.shape.box) &&
        p.shape.size.z > frame.size.z * 0.78,
    );
    if (!inside.length || inside.length > 2) continue;
    inside.sort((a, b) => a.shape.center[axis] - b.shape.center[axis]);
    if (inside.reduce((n, p) => n + p.width, 0) < width * 0.76) continue;
    // The frame must have a genuine hole. Test points across the panel face in the
    // frame plane; a solid wall, even with an overlapping door-shaped part, stays static.
    const face = (v: Vector3) => new Vector3(v[axis], v.z, 0);
    const samples = inside.flatMap((p) =>
      [0.25, 0.5, 0.75].map((f) => face(p.left.clone().lerp(p.right, f).setZ(p.shape.center.z))),
    );
    let covered = false;
    for (let i = 0; i < frame.indices.length && !covered; i += 3) {
      const t = new Triangle(
        ...([0, 1, 2].map((k) => face(frame.vertices[frame.indices[i + k]])) as [
          Vector3,
          Vector3,
          Vector3,
        ]),
      );
      covered = t.getArea() > 1e-8 && samples.some((v) => t.containsPoint(v));
    }
    if (covered) continue;
    for (const [i, p] of inside.entries()) {
      const [lo, hi] = [p.left, p.right].sort((a, b) => a[axis] - b[axis]);
      const hinge = i === 0 ? lo : hi,
        tip = i === 0 ? hi : lo;
      leaves.push({
        parts: [p.shape.index],
        bounds: [...p.shape.box.min.toArray(), ...p.shape.box.max.toArray()],
        motion: {
          sourceId: '',
          kind: 'swing',
          assembly: 'frame/' + frame.index,
          leafRepresentationId: String(parts[p.shape.index].geometryId ?? p.shape.index),
          hingePosition: hinge.toArray(),
          closedTip: tip.toArray(),
          hingeAxis: [0, 0, 1],
          radius: p.width,
          closedAngle: 0,
          openAngle: Math.PI / 2,
          evidence: ['same-product-hollow-frame', 'separate-panel', 'preview-swing'],
        },
      });
      claimed.add(p.shape.index);
    }
  }
  return leaves;
}

function rollupLeaves(shapes: Shape[], parts: readonly ObjectFinePart[]): MappedDoorLeaf[] {
  const horizontal = shapes.filter(
    (s) => Math.max(s.size.x, s.size.y) >= 0.6 && Math.min(s.size.x, s.size.y) <= 0.25,
  );
  const blade = horizontal.filter((s) => s.size.z >= 1.65 && panel(s));
  let slats = blade.length === 1 ? blade : [];
  if (!slats.length) {
    const groups = new Map<string, Shape[]>();
    for (const s of horizontal.filter((s) => s.size.z >= 0.025 && s.size.z < 0.3)) {
      const key = [s.box.min.x, s.box.max.x, s.box.min.y, s.box.max.y]
        .map((v) => Math.round(v * 100))
        .join('/');
      const group = groups.get(key) ?? [];
      group.push(s);
      groups.set(key, group);
    }
    const curtains = [...groups.values()].filter(
      (g) =>
        g.length >= 5 &&
        g
          .sort((a, b) => a.box.min.z - b.box.min.z)
          .every((s, i) => !i || Math.abs(s.box.min.z - g[i - 1].box.max.z) < 0.015),
    );
    if (curtains.length === 1) slats = curtains[0];
  }
  if (!slats.length) return [];
  const box = new Box3();
  for (const s of slats) box.union(s.box);
  const h = box.max.z - box.min.z;
  if (h < 1.65 || h > 8) return [];
  return [
    {
      parts: slats.map((s) => s.index),
      bounds: [...box.min.toArray(), ...box.max.toArray()],
      motion: {
        sourceId: '',
        leafRepresentationId: String(parts[slats[0].index].geometryId ?? slats[0].index),
        kind: 'rollup',
        travel: h,
        hingePosition: box.min.toArray(),
        hingeAxis: [0, 0, 1],
        closedTip: box.max.toArray(),
        radius: Math.max(box.max.x - box.min.x, box.max.y - box.min.y) / 2,
        closedAngle: 0,
        openAngle: 1,
        evidence: ['declared-rollup', 'separate-curtain'],
      },
    },
  ];
}
