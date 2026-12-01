import { footprintAxis } from "./doorFrame.js";
import { Box3, Matrix4, Triangle, Vector3 } from "three";
import type { PatrolMeshPart } from "./doorMesh.js";
import type { DoorMotionDescriptor } from "./doorMotion.js";

export interface DoorOpening {
  start: [number, number, number];
  end: [number, number, number];
  depth: number;
}
export interface MappedDoorLeaf {
  opening?: DoorOpening;
  parts: number[];
  bounds: number[];
  motion: DoorMotionDescriptor;
}
const zUp = new Matrix4().makeRotationX(Math.PI / 2);
function partShape(part: PatrolMeshPart, index: number) {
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
  const axis = footprintAxis(vertices);
  if (!axis) return;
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
  if (
    width < 0.55 ||
    width > 6 ||
    thickness < 0.005 ||
    thickness > Math.min(0.25, width * 0.25)
  )
    return;
  // A closed panel covers its centre. Keep hollow jambs and frames in the static collision mesh.
  const targets = [0.25, 0.5, 0.75].flatMap((u) =>
    [0.3, 0.7].map(
      (z) => new Vector3(min + width * u, box.min.z + shape.size.z * z, 0),
    ),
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
  return { shape, axis, thickness, width, left: end(min), right: end(max) };
}
export function mappedDoorLeaves(
  parts: readonly PatrolMeshPart[],
): MappedDoorLeaf[] {
  const shapes = parts.map(partShape);
  const panels = shapes
    .map(panel)
    .filter((candidate) => candidate !== undefined);
  return framedLeaves(shapes, panels, parts);
}
type Panel = NonNullable<ReturnType<typeof panel>>;

function framedLeaves(
  shapes: Shape[],
  panels: Panel[],
  parts: readonly PatrolMeshPart[],
) {
  const leaves: MappedDoorLeaf[] = [];
  const claimed = new Set<number>();
  for (const frame of shapes) {
    if (frame.size.z < 1.65 || frame.size.z > 4) continue;
    const inside = panels.filter(
      (p) =>
        p.shape !== frame &&
        !claimed.has(p.shape.index) &&
        frame.box.clone().expandByScalar(0.003).containsBox(p.shape.box) &&
        p.shape.size.z > frame.size.z * 0.78,
    );
    if (!inside.length || inside.length > 2) continue;
    const axis = inside[0].axis;
    const span = frameSpan(frame, axis),
      width = span.x;
    if (width < 0.6 || width > 4 || span.y > 0.65) continue;
    inside.sort((a, b) => a.shape.center.dot(axis) - b.shape.center.dot(axis));
    if (inside.reduce((n, p) => n + p.width, 0) < width * 0.76) continue;
    // The frame must have a genuine hole. Test points across the panel face in the
    // frame plane; a solid wall, even with an overlapping door-shaped part, stays static.
    const face = (v: Vector3) => new Vector3(v.dot(axis), v.z, 0);
    const samples = inside.flatMap((p) =>
      [0.25, 0.5, 0.75].map((f) =>
        face(p.left.clone().lerp(p.right, f).setZ(p.shape.center.z)),
      ),
    );
    let covered = false;
    for (let i = 0; i < frame.indices.length && !covered; i += 3) {
      const t = new Triangle(
        ...([0, 1, 2].map((k) =>
          face(frame.vertices[frame.indices[i + k]]),
        ) as [Vector3, Vector3, Vector3]),
      );
      covered = t.getArea() > 1e-8 && samples.some((v) => t.containsPoint(v));
    }
    if (covered) continue;
    for (const [i, p] of inside.entries()) {
      const [lo, hi] = [p.left, p.right].sort(
        (a, b) => a.dot(axis) - b.dot(axis),
      );
      const hinge = i === 0 ? lo : hi,
        tip = i === 0 ? hi : lo;
      leaves.push({
        opening: {
          start: hinge.toArray(),
          end: tip.toArray(),
          depth: p.thickness,
        },
        parts: [p.shape.index],
        bounds: [...p.shape.box.min.toArray(), ...p.shape.box.max.toArray()],
        motion: {
          sourceId: "",
          kind: "swing",
          assembly: "frame/" + frame.index,
          leafRepresentationId: String(
            parts[p.shape.index].geometryId ?? p.shape.index,
          ),
          hingePosition: hinge.toArray(),
          closedTip: tip.toArray(),
          hingeAxis: [0, 0, 1],
          radius: p.width,
          closedAngle: 0,
          openAngle: Math.PI / 2,
          evidence: [
            "same-product-hollow-frame",
            "separate-panel",
            "preview-swing",
          ],
        },
      });
      claimed.add(p.shape.index);
    }
  }
  return leaves;
}

function frameSpan(frame: Shape, axis: Vector3) {
  const across = new Vector3(-axis.y, axis.x, 0);
  const local = new Box3(),
    point = new Vector3();
  for (const v of frame.vertices)
    local.expandByPoint(point.set(v.dot(axis), v.dot(across), v.z));
  return local.getSize(new Vector3());
}
