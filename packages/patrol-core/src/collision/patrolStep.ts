import { Box3, Vector3 } from "three";
import {
  patrolProfile as profile,
  type StepResult,
} from "../navigationQueryPort.js";
import {
  bodyHits,
  supportedInterval,
  supportHeight,
  visitTriangles,
  type PlacedAsset,
} from "./patrolGeometry.js";
import { TreadContacts } from "./treadContacts.js";
import { bridgeFloorSeams } from "./floorSeams.js";

export function solvePatrolStep(
  rows: ReadonlyMap<string, PlacedAsset>,
  box: Box3,
  from: Vector3,
  to: Vector3,
): StepResult {
  let floor = -Infinity,
    sourceId = "",
    roadFloor = -Infinity;
  let footprintFloor = -Infinity,
    footprintSource = "";
  const intervals: [number, number][] = [];
  const treads = new Map<string, TreadContacts>();
  const evidenceBox = box
    .clone()
    .expandByVector(new Vector3(profile.radius, profile.radius, 0));
  for (const row of rows.values()) {
    if (!row.support) continue;
    const contacts =
      row.stairs || row.surfaceOnly ? undefined : new TreadContacts();
    if (contacts) treads.set(row.id, contacts);
    visitTriangles(row, evidenceBox, (t, index) => {
      // IFC stair meshes may wind the tread faces either way. The tread supplies
      // foot height, while separately classified rails remain body obstacles.
      const interval = supportedInterval(t, from, to, row.stairs);
      if (interval) intervals.push(interval);
      const height = supportHeight(
        t,
        to,
        profile.stepDown,
        profile.stepUp,
        row.stairs,
      );
      contacts?.observe(t, index, !!interval || height !== undefined, from, to);
      if (row.surfaceOnly && height !== undefined)
        roadFloor = Math.max(roadFloor, height);
      if (height !== undefined && height > floor) {
        floor = height;
        sourceId = row.id;
      }
      return false;
    });
    contacts?.connect();
    if (contacts && contacts.targetFloor > footprintFloor) {
      footprintFloor = contacts.targetFloor;
      footprintSource = row.id;
    }
  }
  const gaps = supportGaps(intervals);
  if (gaps.length) {
    const seam = bridgeFloorSeams(rows, from, to, gaps);
    if (!seam) return { reason: "无连续落脚面" };
    if (!sourceId) {
      floor = seam.feet.z;
      sourceId = seam.sourceId;
    }
  }
  if (!sourceId) return { reason: "无连续落脚面" };
  const onRoad = floor - roadFloor <= profile.stepUp;
  const feet = to.clone().setZ(floor),
    blocked = testBody(rows, box, from, feet, treads, onRoad);
  if (!blocked) return { feet, sourceId };
  // A premature lift can hit the underside of the next landing. Prefer the centre-supported route.
  // Only retry a reached tread of the obstructing support, sweeping the full capsule again.
  if (footprintFloor > floor && blocked.blockerId === footprintSource) {
    const lifted = to.clone().setZ(footprintFloor);
    if (!testBody(rows, box, from, lifted, treads, onRoad))
      return { feet: lifted, sourceId: footprintSource };
  }
  return blocked;
}

function supportGaps(intervals: [number, number][]) {
  intervals.sort((a, b) => a[0] - b[0]);
  const gaps: [number, number][] = [];
  let covered = 0;
  for (const [start, end] of intervals) {
    if (start > covered + 1e-8) gaps.push([covered, start]);
    covered = Math.max(covered, end);
  }
  if (covered < 1 - 1e-8) gaps.push([covered, 1]);
  return gaps;
}

function testBody(
  rows: ReadonlyMap<string, PlacedAsset>,
  box: Box3,
  from: Vector3,
  feet: Vector3,
  treads: Map<string, TreadContacts>,
  onRoad: boolean,
) {
  for (const row of rows.values()) {
    if (row.stairs || row.surfaceOnly || (onRoad && row.groundFitting))
      continue;
    const tread = treads.get(row.id);
    let overhead = false,
      triangleIndex = -1;
    let contactNormal: Vector3 | undefined;
    if (
      visitTriangles(row, box, (t, index) => {
        if (
          tread?.faces.has(index) ||
          !bodyHits(t, from, feet) ||
          tread?.allowsContact(t)
        )
          return false;
        triangleIndex = index;
        contactNormal = t.getNormal(new Vector3());
        overhead =
          Math.min(t.a.z, t.b.z, t.c.z) >=
          Math.max(from.z, feet.z) + profile.eyeHeight - profile.radius;
        return true;
      })
    ) {
      const part = row.asset.partRanges?.find(
        (p) => p.first <= triangleIndex && triangleIndex < p.end,
      );
      return {
        reason: overhead ? "头顶净空不足" : "前方受阻",
        blockerId: row.id,
        triangleIndex:
          part?.triangles?.[triangleIndex - part.first] ??
          (part ? triangleIndex - part.first : triangleIndex),
        partIndex: part?.partIndex,
        geometryId: part?.geometryId,
        contactNormal,
      };
    }
  }
  return undefined;
}
