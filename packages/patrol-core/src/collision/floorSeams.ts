import { Box3, Vector3, type Triangle } from "three";
import {
  supportedInterval,
  supportHeight,
  visitTriangles,
  type PlacedAsset,
} from "./patrolGeometry.js";

// A seam needs measured support on both sides on the same level.
const seamWidth = 0.03;
const landingJoint = 0.09;
const levelTolerance = 0.005;
const diagonal = Math.SQRT1_2;
const directions = [
  [1, 0],
  [0, 1],
  [diagonal, diagonal],
  [diagonal, -diagonal],
];
type Support = { feet: Vector3; sourceId: string };
type Face = { triangle: Triangle; id: string; twoSided?: boolean };

// For oblique joints the shortest crossing is perpendicular to the actual floor edge.
// Try it when the fixed horizontal probes could not establish the two supports.
function* seamDirections(p: Vector3, faces: Face[], reach: number) {
  yield* directions;
  let best = reach * reach,
    dx = 0,
    dy = 0;
  for (const {
    triangle: { a, b, c },
  } of faces) {
    for (const [start, end] of [
      [a, b],
      [b, c],
      [c, a],
    ]) {
      const x = end.x - start.x,
        y = end.y - start.y,
        lengthSq = x * x + y * y;
      if (!lengthSq) continue;
      const t = Math.max(
        0,
        Math.min(1, ((p.x - start.x) * x + (p.y - start.y) * y) / lengthSq),
      );
      const ex = start.x + t * x - p.x,
        ey = start.y + t * y - p.y,
        distanceSq = ex * ex + ey * ey;
      if (distanceSq > 1e-18 && distanceSq < best) {
        best = distanceSq;
        dx = ex;
        dy = ey;
      }
    }
  }
  if (dx || dy) yield [dx / Math.sqrt(best), dy / Math.sqrt(best)];
}

function acrossSeam(
  p: Vector3,
  faces: Face[],
  reach: number,
): Support | undefined {
  for (const [dx, dy] of seamDirections(p, faces, reach)) {
    const offset = new Vector3(dx * reach, dy * reach, 0);
    const a = p.clone().sub(offset),
      b = p.clone().add(offset);
    let left = -Infinity,
      right = Infinity,
      low = 0,
      high = 0,
      id = "";
    let leftStair = false,
      rightStair = false;
    for (const face of faces) {
      const interval = supportedInterval(face.triangle, a, b, face.twoSided);
      if (!interval) continue;
      const t = Math.max(interval[0], Math.min(0.5, interval[1]));
      const probe = a.clone().lerp(b, t);
      const z = supportHeight(
        face.triangle,
        probe,
        levelTolerance,
        levelTolerance,
        face.twoSided,
      );
      if (z === undefined) continue;
      if (t === 0.5) return { feet: p.clone().setZ(z), sourceId: face.id };
      if (t < 0.5 && t > left) {
        left = t;
        low = z;
        leftStair = !!face.twoSided;
        id = face.id;
      }
      if (t > 0.5 && t < right) {
        right = t;
        high = z;
        rightStair = !!face.twoSided;
      }
    }
    const allowed = leftStair !== rightStair ? landingJoint : seamWidth;
    if (
      (right - left) * 2 * reach <= allowed + 1e-7 &&
      Math.abs(high - low) <= levelTolerance
    ) {
      const z = low + ((high - low) * (0.5 - left)) / (right - left);
      return { feet: p.clone().setZ(z), sourceId: id };
    }
  }
}

export function bridgeFloorSeams(
  rows: ReadonlyMap<string, PlacedAsset>,
  from: Vector3,
  to: Vector3,
  gaps: readonly [number, number][],
): Support | undefined {
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  // Actual walking ticks are shorter than this. Do not sample a long unsupported span.
  if (gaps.some(([a, b]) => (b - a) * distance > 0.12)) return;
  const reach = Array.from(rows.values()).some((row) => row.stairs)
    ? landingJoint
    : seamWidth;
  const region = new Box3()
    .setFromPoints([from, to])
    .expandByVector(new Vector3(reach, reach, levelTolerance));
  const faces: Face[] = [];
  for (const row of rows.values()) {
    if (!row.support) continue;
    visitTriangles(row, region, (t) => {
      if (
        Math.max(t.a.z, t.b.z, t.c.z) >= from.z - levelTolerance &&
        Math.min(t.a.z, t.b.z, t.c.z) <= from.z + levelTolerance &&
        Math.abs(t.getNormal(new Vector3()).z) >= 0.995
      )
        faces.push({ triangle: t.clone(), id: row.id, twoSided: row.stairs });
      return false;
    });
  }
  let support: Support | undefined;
  for (const [a, b] of gaps) {
    const count = Math.max(
      2,
      Math.ceil(((b - a) * distance) / (seamWidth / 2)),
    );
    for (let i = 0; i <= count; i++) {
      const p = from.clone().lerp(to, a + ((b - a) * i) / count);
      support = acrossSeam(p, faces, reach);
      if (!support) return;
    }
  }
  return support;
}
