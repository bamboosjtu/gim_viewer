import { Box3, Vector3, type Triangle } from "three";
import { patrolProfile as profile } from "../patrolProfile.js";
import {
  sphereSweepHits,
  supportHeight,
  visitTriangles,
  type PlacedAsset,
} from "./patrolGeometry.js";

const reach = 1.35;
const maxWidth = 0.75;
const maxRailHeight = 1.6;
// A local viewpoint transfer may descend one storey. The destination always comes from the model.
const maxDrop = 8;
type Nearby = (box: Box3) => ReadonlyMap<string, PlacedAsset>;
export interface BarrierSection {
  direction: Vector3;
  near: number;
  far: number;
  crest: number;
}

function sectionOf(triangle: Triangle, feet: Vector3, dir: Vector3) {
  let near = Infinity,
    far = -Infinity,
    crest = -Infinity;
  const side = (p: Vector3) => (p.x - feet.x) * dir.y - (p.y - feet.y) * dir.x;
  function point(p: Vector3) {
    const along = (p.x - feet.x) * dir.x + (p.y - feet.y) * dir.y;
    near = Math.min(near, along);
    far = Math.max(far, along);
    crest = Math.max(crest, p.z);
  }
  const vertices = [triangle.a, triangle.b, triangle.c];
  for (let i = 0; i < 3; i++) {
    const a = vertices[i],
      b = vertices[(i + 1) % 3],
      sa = side(a),
      sb = side(b);
    if (Math.abs(sa) < 1e-7) point(a);
    if (sa * sb < 0) point(a.clone().lerp(b, sa / (sa - sb)));
  }
  if (far >= 0 && near <= reach + maxWidth) return { near, far, crest };
}

/** Intersect the actual rail at this heading. Its full bounding box can enclose an entire balcony. */
export function barrierSection(
  row: PlacedAsset,
  feet: Vector3,
  yaw: number,
): BarrierSection | undefined {
  const direction = new Vector3(Math.sin(yaw), Math.cos(yaw), 0);
  const end = feet.clone().addScaledVector(direction, reach + maxWidth);
  const region = new Box3().setFromPoints([feet, end]).expandByScalar(0.001);
  region.max.z = feet.z + maxRailHeight + profile.radius;
  let near = Infinity,
    far = -Infinity,
    crest = -Infinity;
  visitTriangles(row, region, (t) => {
    const cut = sectionOf(t, feet, direction);
    if (cut) {
      near = Math.min(near, cut.near);
      far = Math.max(far, cut.far);
      crest = Math.max(crest, cut.crest);
    }
    return false;
  });
  if (
    near < 0 ||
    near > reach ||
    far - near > maxWidth ||
    crest < feet.z + 0.1 ||
    crest > feet.z + maxRailHeight
  )
    return;
  return { direction, near, far, crest };
}

function clearSweep(from: Vector3, to: Vector3, nearby: Nearby) {
  const radius = profile.radius;
  const box = new Box3().setFromPoints([from, to]).expandByScalar(radius);
  for (const row of nearby(box).values())
    if (visitTriangles(row, box, (t) => sphereSweepHits(t, from, to, radius)))
      return false;
  return true;
}

/** Cross above the local crest, then follow the clear landing column to its highest support. */
export function crossBarrier(
  feet: Vector3,
  section: BarrierSection,
  nearby: Nearby,
  stand: (p: Vector3) => { feet: Vector3; sourceId: string } | undefined,
  drop = maxDrop,
) {
  for (const extra of [0.12, 0.12 + profile.radius]) {
    const point = feet
      .clone()
      .addScaledVector(section.direction, section.far + profile.radius + extra);
    const landing = landAcross(feet, section, nearby, stand, drop, point);
    if (landing) return landing;
  }
}

function landAcross(
  feet: Vector3,
  section: BarrierSection,
  nearby: Nearby,
  stand: (p: Vector3) => { feet: Vector3; sourceId: string } | undefined,
  drop: number,
  point: Vector3,
) {
  const column = new Box3(
    point.clone().setZ(feet.z - drop),
    point.clone().setZ(feet.z + profile.stepUp),
  );
  let floor = -Infinity;
  for (const row of nearby(column).values()) {
    if (!row.support) continue;
    visitTriangles(row, column, (t) => {
      const z = supportHeight(t, point, drop, profile.stepUp, row.stairs);
      if (z !== undefined) floor = Math.max(floor, z);
      return false;
    });
  }
  if (!Number.isFinite(floor)) return;
  const landing = stand(point.clone().setZ(floor));
  if (!landing || Math.abs(landing.feet.z - floor) > 0.015) return;
  const eye = feet.clone().setZ(feet.z + profile.eyeHeight);
  const above = eye
    .clone()
    .setZ(Math.max(eye.z, section.crest + profile.radius + 0.025));
  const over = point.clone().setZ(above.z),
    bottom = landing.feet
      .clone()
      .setZ(landing.feet.z + profile.height - profile.radius);
  if (
    !clearSweep(eye, above, nearby) ||
    !clearSweep(above, over, nearby) ||
    !clearSweep(over, bottom, nearby)
  )
    return;
  return landing;
}
