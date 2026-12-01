import { Box3, Vector3 } from "three";
import { patrolProfile } from "../patrolProfile.js";
import {
  supportHeight,
  visitTriangles,
  type PlacedAsset,
} from "./patrolGeometry.js";
import { TreadContacts } from "./treadContacts.js";

function topOf(row: PlacedAsset) {
  const b = row.asset.nodes[0].bounds;
  return new Box3(
    new Vector3().fromArray(b),
    new Vector3().fromArray(b, 3),
  ).applyMatrix4(row.matrix).max.z;
}

/** An independently supported walk can step on the measured top of a low solid, including a beam projecting through a slab. */
export function lowObstacleTreads(
  blocker: PlacedAsset,
  rows: ReadonlyMap<string, PlacedAsset>,
  region: Box3,
  from: Vector3,
  floor: Vector3,
  contacts: Map<string, TreadContacts>,
  floorId: string,
) {
  const ceiling = Math.min(from.z, floor.z) + patrolProfile.stepUp + 1e-5;
  if (blocker.support || topOf(blocker) > ceiling) return;
  let height = floor.z,
    sourceId = floorId;
  for (const row of rows.values()) {
    if (row.support || topOf(row) > ceiling) continue;
    const tread = new TreadContacts();
    visitTriangles(row, region, (triangle, index) => {
      const z = supportHeight(triangle, floor);
      tread.observe(triangle, index, z !== undefined, from, floor);
      if (z !== undefined && z > height) {
        height = z;
        sourceId = row.id;
      }
      return false;
    });
    if (tread.faces.size) {
      tread.connect();
      contacts.set(row.id, tread);
    }
  }
  if (contacts.has(blocker.id))
    return { feet: floor.clone().setZ(height), sourceId };
}
