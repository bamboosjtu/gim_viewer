import { Matrix4, Vector3 } from "three";
import type { PatrolMeshPart } from "./doorMesh.js";
import { doorFrame } from "./doorFrame.js";
import { patrolProfile } from "./patrolProfile.js";

export interface PatrolWindow {
  center: [number, number, number];
  normal: [number, number, number];
  width: number;
  height: number;
  depth: number;
}

/** Derive a virtual viewpoint crossing from this product's placed mesh. */
export function windowGeometry(parts: PatrolMeshPart[], inferGlass: boolean) {
  const frame = doorFrame(parts);
  if (!frame) return;
  const size = frame.bounds.getSize(new Vector3()),
    acrossX = size.x < size.y;
  const normal = new Vector3(
    acrossX ? 1 : 0,
    acrossX ? 0 : 1,
    0,
  ).transformDirection(frame.rotation);
  const center = frame.bounds
    .getCenter(new Vector3())
    .applyMatrix4(frame.rotation);
  if (inferGlass && !parts.some((p) => p.color[3] < 1)) {
    const toLocal = frame.inverse
      .clone()
      .multiply(new Matrix4().makeRotationX(Math.PI / 2));
    for (const part of parts)
      if (isFilledPane(part, toLocal, acrossX))
        part.color = [...part.color.slice(0, 3), 0.25];
  }
  return {
    center: center.toArray(),
    normal: normal.toArray(),
    width: Math.max(size.x, size.y),
    depth: Math.min(size.x, size.y),
    height: size.z,
  };
}

function isFilledPane(
  part: PatrolMeshPart,
  toLocal: Matrix4,
  acrossX: boolean,
) {
  const matrix = toLocal.clone().multiply(new Matrix4().fromArray(part.matrix));
  const p = new Vector3(),
    along = acrossX ? "y" : "x",
    normal = acrossX ? "x" : "y";
  let u0 = Infinity,
    u1 = -Infinity,
    z0 = Infinity,
    z1 = -Infinity,
    n0 = Infinity,
    n1 = -Infinity,
    area = 0;
  for (let i = 0; i < part.indices.length; i += 3) {
    const points = [];
    for (let j = 0; j < 3; j++) {
      p.fromArray(part.vertices, 6 * part.indices[i + j]).applyMatrix4(matrix);
      const u = p[along],
        n = p[normal];
      u0 = Math.min(u0, u);
      u1 = Math.max(u1, u);
      z0 = Math.min(z0, p.z);
      z1 = Math.max(z1, p.z);
      n0 = Math.min(n0, n);
      n1 = Math.max(n1, n);
      points.push([u, p.z]);
    }
    const [a, b, c] = points;
    area +=
      Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) /
      2;
  }
  const width = u1 - u0,
    height = z1 - z0;
  return (
    width >= 0.18 &&
    height >= 0.18 &&
    n1 - n0 <= 0.065 &&
    area >= 0.85 * width * height
  );
}

/** Intersect the user's sight line with the opening; keep the projected landing in its clear width. */
export function windowDestination(
  window: PatrolWindow,
  feet: Vector3,
  yaw: number,
  pitch: number,
) {
  const normal = new Vector3(...window.normal),
    center = new Vector3(...window.center);
  const tangent = new Vector3(-normal.y, normal.x, 0);
  const forward = new Vector3(Math.sin(yaw), Math.cos(yaw), 0);
  const side = feet.clone().sub(center).dot(normal),
    facing = forward.dot(normal);
  if (
    side * facing >= 0 ||
    Math.abs(facing) < 0.5 ||
    window.width < 2 * patrolProfile.radius + 0.03 ||
    window.height < 0.4
  )
    return;
  if (
    center.z - window.height / 2 > feet.z + patrolProfile.eyeHeight ||
    center.z + window.height / 2 < feet.z + 0.35
  )
    return;
  const distance = -side / facing;
  if (!(distance <= 1.8 && distance >= 0.01)) return;
  const hit = feet.clone().addScaledVector(forward, distance);
  const z = feet.z + patrolProfile.eyeHeight + distance * Math.tan(pitch);
  const offset = hit.sub(center).dot(tangent),
    clear = window.width / 2 - patrolProfile.radius;
  if (Math.abs(offset) > clear || Math.abs(z - center.z) > window.height / 2)
    return;
  const point = center
    .addScaledVector(tangent, offset)
    .addScaledVector(
      normal,
      -Math.sign(side) * (window.depth / 2 + patrolProfile.radius + 0.15),
    )
    .setZ(feet.z);
  // A thick/invalid proxy must not turn a local viewpoint change into a long relocation.
  if (!(point.distanceToSquared(feet) <= 3 * 3)) return;
  return { point, distance };
}
