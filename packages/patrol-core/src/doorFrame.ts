import { Box3, Matrix4, Vector3 } from "three";
import type { PatrolMeshPart } from "./doorMesh.js";

const turn = (a: Vector3, b: Vector3, c: Vector3) =>
  (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

function hullSide(points: Vector3[]) {
  const side: Vector3[] = [];
  for (const point of points) {
    while (
      side.length >= 2 &&
      turn(side[side.length - 2], side[side.length - 1], point) <= 0
    )
      side.pop();
    side.push(point);
  }
  side.pop();
  return side;
}

/** Narrowest horizontal strip containing the footprint. The opposite vertex advances
 * monotonically around the convex hull, independent of triangle winding or tessellation. */
export function footprintAxis(points: readonly Vector3[]) {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const unique = sorted.filter(
    (p, i) => !i || p.x !== sorted[i - 1].x || p.y !== sorted[i - 1].y,
  );
  if (unique.length < 2) return;
  const hull = hullSide(unique).concat(hullSide(unique.reverse()));
  let opposite = 1,
    best = Infinity;
  const axis = new Vector3();
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i],
      b = hull[(i + 1) % hull.length],
      length = Math.hypot(b.x - a.x, b.y - a.y);
    const area = (k: number) => turn(a, b, hull[k % hull.length]);
    while (area(opposite + 1) > area(opposite)) opposite++;
    const depth = area(opposite) / length;
    if (depth < best) {
      best = depth;
      axis.set((b.x - a.x) / length, (b.y - a.y) / length, 0);
    }
  }
  if ((Math.abs(axis.x) >= Math.abs(axis.y) ? axis.x : axis.y) < 0)
    axis.negate();
  return axis;
}

export function doorFrame(parts: readonly PatrolMeshPart[]) {
  const points: Vector3[] = [];
  const toSource = new Matrix4().makeRotationX(Math.PI / 2);
  for (const part of parts) {
    const matrix = toSource
      .clone()
      .multiply(new Matrix4().fromArray(part.matrix));
    const used = new Uint8Array(part.vertices.length / 6);
    for (const index of part.indices) {
      if (used[index]) continue;
      used[index] = 1;
      points.push(
        new Vector3().fromArray(part.vertices, index * 6).applyMatrix4(matrix),
      );
    }
  }
  const axis = footprintAxis(points);
  if (!axis) return;
  const bearing = Math.atan2(axis.y, axis.x);
  const angle = bearing - (Math.round(bearing / (Math.PI / 2)) * Math.PI) / 2;
  const rotation = new Matrix4().makeRotationZ(angle),
    inverse = rotation.clone().transpose();
  const bounds = new Box3();
  for (const point of points) bounds.expandByPoint(point.applyMatrix4(inverse));
  return {
    bounds,
    rotation,
    inverse,
    toIfc: new Matrix4().makeRotationY(angle),
  };
}
