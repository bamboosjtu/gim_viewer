import { Box3, Matrix4, Vector3 } from "three";
import type { DoorMotionDescriptor } from "./doorMotion.js";
import type { PatrolSource, StepResult } from "./navigationQueryPort.js";
import { patrolProfile } from "./navigationQueryPort.js";

/** Blender adds floor at the source sill and extends it 0.35 m normal to the opening. */
export function doorSill(id: string, opening: Box3): PatrolSource {
  const bounds = opening.clone();
  const axis =
    bounds.max.x - bounds.min.x < bounds.max.y - bounds.min.y ? "x" : "y";
  bounds.min[axis] -= 0.35;
  bounds.max[axis] += 0.35;
  bounds.max.z = bounds.min.z;
  const size = bounds.getSize(new Vector3());
  return {
    id: id + "/sill",
    assetKey: "door-sill-v1",
    matrix: new Matrix4().makeScale(size.x, size.y, 1).setPosition(bounds.min),
    bounds,
    support: true,
    surfaceOnly: true,
    approximate: true,
    load: () =>
      Promise.resolve([
        {
          positions: Float32Array.of(0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0),
          indices: Uint32Array.of(0, 1, 2, 0, 2, 3),
          matrix: new Matrix4().toArray(),
        },
      ]),
  };
}
interface PassageResult {
  status: string;
  blocker?: StepResult;
  left?: StepResult;
  right?: StepResult;
}

type TestStep = (from: Vector3, to: Vector3) => StepResult;

export function inspectPassage(
  doors: readonly DoorMotionDescriptor[],
  feet: Vector3,
  test: TestStep,
): PassageResult {
  const a = new Vector3(...doors[0].hingePosition),
    b = new Vector3(...doors[0].closedTip);
  if (doors.length === 2) b.fromArray(doors[1].hingePosition);
  if (doors[0].kind === "rollup") {
    const half = b.clone().sub(a).multiplyScalar(0.5);
    b.copy(a).add(half);
    a.sub(half);
  }
  const direction = b.clone().sub(a).setZ(0);
  if (direction.lengthSq() < 0.25) return { status: "unverified" };
  // Door jambs are capsule blockers. Sample inside the clear opening rather than at a
  // fixed 0.38 m, otherwise a normal 0.9-1.2 m door reports "受阻" after the leaf opens.
  const clearHalf = direction.length() / 2 - patrolProfile.radius - 0.02;
  const offset = Math.min(0.38, clearHalf);
  if (offset < 0.05) return { status: "narrow-opening" };
  const side = new Vector3(-direction.y, direction.x, 0)
    .normalize()
    .multiplyScalar(offset);
  const middle = a.clone().lerp(b, 0.5).setZ(feet.z);
  const left = test(middle.clone().add(side), middle.clone().add(side));
  const right = test(middle.clone().sub(side), middle.clone().sub(side));
  if (!("feet" in left) || !("feet" in right))
    return { status: "missing-approach-support", left, right };
  return cross(left.feet, right.feet, test);
}

export function cross(left: Vector3, right: Vector3, test: TestStep) {
  let from = left;
  for (let i = 1; i <= 10; i++) {
    const hit = test(from, left.clone().lerp(right, i / 10));
    if (!("feet" in hit))
      return {
        status: hit.blockerId ? "blocked" : "support-gap",
        blocker: hit,
      };
    from = hit.feet;
  }
  return { status: "collision-verified" };
}
