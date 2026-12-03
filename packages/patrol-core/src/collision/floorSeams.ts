import { patrolProfile } from "../patrolProfile.js";
import { Box3, Vector3, type Triangle } from "three";
import {
  supportedInterval,
  transverseToSlope,
  supportHeight,
  visitTriangles,
  type PlacedAsset,
} from "./patrolGeometry.js";

// Limits apply to actual edge-to-edge gaps between walkable surfaces (metres).
const seamWidth = 0.03;
const landingJoint = 0.09;
const rampJoint = 0.12;
const jointHeight = 0.05;
const searchHeight =
  jointHeight +
  rampJoint * Math.tan((patrolProfile.maxSlopeDegrees * Math.PI) / 180);
const minUp = Math.cos((patrolProfile.maxSlopeDegrees * Math.PI) / 180);
const epsilon = 1e-6;
const parallelTolerance = Math.sin((5 * Math.PI) / 180);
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
      if (distanceSq < best) {
        best = distanceSq;
        dx = -y / Math.sqrt(lengthSq);
        dy = x / Math.sqrt(lengthSq);
      }
    }
  }
  if (dx || dy) yield [dx, dy];
}

type Contact = { t: number; point: Vector3; face: Face };
type Edge = [Vector3, Vector3];

function* boundaryAt({ point, face }: Contact): Generator<Edge> {
  const v = [face.triangle.a, face.triangle.b, face.triangle.c];
  for (let i = 0; i < 3; i++) {
    const a = v[i],
      b = v[(i + 1) % 3],
      dx = b.x - a.x,
      dy = b.y - a.y,
      len = Math.hypot(dx, dy);
    if (!len) continue;
    const x = point.x - a.x,
      y = point.y - a.y,
      u = (x * dx + y * dy) / len;
    if (
      u >= -epsilon &&
      u <= len + epsilon &&
      Math.abs(x * dy - y * dx) <= epsilon * len
    )
      yield [a, b];
  }
}

function rampEnd([a, b]: Edge, face: Face) {
  const n = face.triangle.getNormal(new Vector3()),
    grade = Math.hypot(n.x, n.y);
  const dx = b.x - a.x,
    dy = b.y - a.y;
  return grade > 0.01 && transverseToSlope(n, dx, dy);
}

function facesGap([a, b]: Edge, face: Face, other: Vector3) {
  const side = (p: Vector3) =>
    (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
  const interior =
    side(face.triangle.a) + side(face.triangle.b) + side(face.triangle.c);
  return interior * side(other) < 0;
}
function overlappingEdges([a, b]: Edge, [c, d]: Edge, p: Vector3) {
  const dx = b.x - a.x,
    dy = b.y - a.y,
    len = Math.hypot(dx, dy),
    vx = d.x - c.x,
    vy = d.y - c.y;
  if (
    Math.abs(dx * vy - dy * vx) >
    parallelTolerance * len * Math.hypot(vx, vy)
  )
    return false;
  const project = (p: Vector3) => ((p.x - a.x) * dx + (p.y - a.y) * dy) / len;
  const u = project(c),
    v = project(d);
  const lo = Math.max(0, Math.min(u, v)),
    hi = Math.min(len, Math.max(u, v)),
    at = project(p);
  return (
    hi - lo >= patrolProfile.radius && at >= lo - epsilon && at <= hi + epsilon
  );
}

function matchesJoint(
  left: Contact,
  right: Contact,
  width: number,
  p: Vector3,
) {
  if (Math.abs(left.point.z - right.point.z) > jointHeight + epsilon)
    return false;
  if (width <= seamWidth + epsilon) return true;
  if (
    width <= landingJoint + epsilon &&
    !!left.face.twoSided !== !!right.face.twoSided
  )
    return true;
  if (width > rampJoint + epsilon) return false;
  for (const l of boundaryAt(left)) {
    for (const r of boundaryAt(right)) {
      if (
        (rampEnd(l, left.face) || rampEnd(r, right.face)) &&
        overlappingEdges(l, r, p) &&
        facesGap(l, left.face, right.point) &&
        facesGap(r, right.face, left.point)
      )
        return true;
    }
  }
  return false;
}

function acrossDirection(
  p: Vector3,
  faces: Face[],
  dx: number,
  dy: number,
): Support | undefined {
  const offset = new Vector3(dx * rampJoint, dy * rampJoint, 0),
    a = p.clone().sub(offset),
    b = p.clone().add(offset);
  let left: Contact | undefined, right: Contact | undefined;
  for (const face of faces) {
    const interval = supportedInterval(face.triangle, a, b, face.twoSided);
    if (!interval) continue;
    const t = Math.max(interval[0], Math.min(0.5, interval[1]));
    const point = a.clone().lerp(b, t);
    const z = supportHeight(
      face.triangle,
      point,
      searchHeight,
      searchHeight,
      face.twoSided,
    );
    if (z === undefined) continue;
    point.z = z;
    if (t === 0.5) return { feet: point, sourceId: face.id };
    if (t < 0.5 && (!left || t > left.t)) left = { face, point, t };
    if (t > 0.5 && (!right || t < right.t)) right = { face, point, t };
  }
  if (
    !left ||
    !right ||
    !matchesJoint(left, right, (right.t - left.t) * 2 * rampJoint, p)
  )
    return;
  return {
    feet: left.point
      .clone()
      .lerp(right.point, (0.5 - left.t) / (right.t - left.t)),
    sourceId: left.face.id,
  };
}

function acrossSeam(p: Vector3, faces: Face[]) {
  for (const [dx, dy] of seamDirections(p, faces, rampJoint)) {
    const support = acrossDirection(p, faces, dx, dy);
    if (support) return support;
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
  if (gaps.some(([a, b]) => (b - a) * distance > rampJoint + epsilon)) return;
  const region = new Box3()
    .setFromPoints([from, to])
    .expandByVector(new Vector3(rampJoint, rampJoint, searchHeight));
  const faces: Face[] = [];
  for (const row of rows.values()) {
    if (!row.support) continue;
    visitTriangles(row, region, (t) => {
      const up = t.getNormal(new Vector3()).z;
      if (
        Math.max(t.a.z, t.b.z, t.c.z) >= from.z - searchHeight &&
        Math.min(t.a.z, t.b.z, t.c.z) <= from.z + searchHeight &&
        (row.stairs ? Math.abs(up) : up) >= minUp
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
      support = acrossSeam(p, faces);
      if (!support) return;
    }
  }
  return support;
}
