import { Box3, Matrix4, Vector3 } from 'three';
import { buildPatrolAsset, type PlacedAsset } from './collision/patrolGeometry.js';
import type { DoorMotionDescriptor } from './doorMotion.js';
import type { StepResult } from './navigationQueryPort.js';
import { patrolProfile } from './navigationQueryPort.js';

export interface DoorThreshold {
  asset: PlacedAsset;
  bounds: Box3;
  supportIds: string[];
}
interface PassageResult {
  status: string;
  threshold?: DoorThreshold;
  blocker?: StepResult;
  left?: StepResult;
  right?: StepResult;
}

type TestStep = (from: Vector3, to: Vector3) => StepResult;

export function inspectPassage(
  id: string,
  doors: readonly DoorMotionDescriptor[],
  feet: Vector3,
  test: TestStep,
): PassageResult {
  const a = new Vector3(...doors[0].hingePosition),
    b = new Vector3(...doors[0].closedTip);
  if (doors.length === 2) b.fromArray(doors[1].hingePosition);
  if (doors[0].kind === 'rollup') a.z = b.z = Math.min(a.z, b.z);
  const direction = b.clone().sub(a).setZ(0);
  if (direction.lengthSq() < 0.25) return { status: 'unverified' };
  // Door jambs are capsule blockers. Sample inside the clear opening rather than at a
  // fixed 0.38 m, otherwise a normal 0.9-1.2 m door reports "受阻" after the leaf opens.
  const clearHalf = direction.length() / 2 - patrolProfile.radius - 0.02;
  const offset = Math.min(0.38, clearHalf);
  if (offset < 0.05) return { status: 'narrow-opening' };
  const side = new Vector3(-direction.y, direction.x, 0).normalize().multiplyScalar(offset);
  const middle = a.clone().lerp(b, 0.5).setZ(feet.z);
  const left = test(middle.clone().add(side), middle.clone().add(side));
  const right = test(middle.clone().sub(side), middle.clone().sub(side));
  if (!('feet' in left) || !('feet' in right))
    return { status: 'missing-approach-support', left, right };
  const initial = cross(left.feet, right.feet, test);
  if (initial.status !== 'support-gap') return initial;
  if (Math.abs(left.feet.z - right.feet.z) > 0.08) return initial;
  const z = (left.feet.z + right.feet.z) / 2;
  const corners = [a.clone().lerp(b, 0.15), a.clone().lerp(b, 0.85)].flatMap((v) => [
    v.clone().sub(side).setZ(z),
    v.clone().add(side).setZ(z),
  ]);
  const evidence = corners.map((v) => test(v, v));
  if (evidence.some((hit) => !('feet' in hit) || Math.abs(hit.feet.z - z) > 0.08)) return initial;
  const matrix = new Matrix4(),
    threshold = {
      asset: {
        id: 'threshold:' + id,
        support: true,
        surfaceOnly: true,
        mirror: false,
        matrix,
        inverse: matrix,
        asset: buildPatrolAsset([
          {
            positions: new Float32Array(corners.flatMap((v) => v.toArray())),
            indices: Uint32Array.of(0, 2, 1, 2, 3, 1),
            matrix: matrix.toArray(),
          },
        ]),
      },
      bounds: new Box3().setFromPoints(corners),
      supportIds: [...new Set(evidence.flatMap((hit) => ('feet' in hit ? [hit.sourceId] : [])))],
    };
  return { ...initial, threshold };
}

export function cross(left: Vector3, right: Vector3, test: TestStep) {
  let from = left;
  for (let i = 1; i <= 10; i++) {
    const hit = test(from, left.clone().lerp(right, i / 10));
    if (!('feet' in hit))
      return { status: hit.blockerId ? 'blocked' : 'support-gap', blocker: hit };
    from = hit.feet;
  }
  return { status: 'collision-verified' };
}
