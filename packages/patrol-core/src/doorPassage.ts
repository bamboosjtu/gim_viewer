import type { DoorOpening } from "./mappedDoorLeaves.js";
import { Box3, Matrix4, Vector3 } from "three";
import type { DoorMotionDescriptor } from "./doorMotion.js";
import type { PatrolSource, StepResult } from "./navigationQueryPort.js";
import { patrolProfile } from "./navigationQueryPort.js";

/** Blender adds floor at the source sill and extends it 0.35 m normal to the opening. */
function sillPlacement(box: Box3, opening?: DoorOpening) {
  const min = box.min,
    max = box.max,
    middle = box.getCenter(new Vector3());
  const alongX = max.x - min.x >= max.y - min.y;
  const a = opening
    ? new Vector3(...opening.start)
    : new Vector3(alongX ? min.x : middle.x, alongX ? middle.y : min.y, min.z);
  const b = opening
    ? new Vector3(...opening.end)
    : new Vector3(alongX ? max.x : middle.x, alongX ? middle.y : max.y, min.z);
  const width = b.sub(a).setZ(0);
  const across = new Vector3(-width.y, width.x, 0)
    .normalize()
    .multiplyScalar(
      (opening?.depth ?? (alongX ? max.y - min.y : max.x - min.x)) + 0.7,
    );
  const matrix = new Matrix4()
    .makeBasis(width, across, new Vector3(0, 0, 1))
    .setPosition(a.addScaledVector(across, -0.5));
  const bounds = new Box3(new Vector3(), new Vector3(1, 1, 0)).applyMatrix4(
    matrix,
  );
  return { matrix, bounds };
}
export function doorSill(
  id: string,
  box: Box3,
  opening?: DoorOpening,
): PatrolSource {
  const { matrix, bounds } = sillPlacement(box, opening);
  return {
    id: id + "/sill",
    assetKey: "door-sill-v1",
    matrix,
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
  // A fixed low louvre can intersect the standing capsule at the first probe.
  // Start farther out in that case and traverse the entire opening from there.
  const approach = (distance: number) => {
    const delta = side.clone().setLength(distance);
    const a = middle.clone().add(delta),
      b = middle.clone().sub(delta);
    return [test(a, a), test(b, b)] as const;
  };
  let [left, right] = approach(offset);
  if (!("feet" in left) || !("feet" in right))
    [left, right] = approach(offset + patrolProfile.radius + 0.12);
  return "feet" in left && "feet" in right
    ? cross(left.feet, right.feet, test)
    : { status: "missing-approach-support", left, right };
}

export function cross(left: Vector3, right: Vector3, test: TestStep) {
  let from = left;
  const direction = right.clone().sub(left).setZ(0);
  for (let i = 1; i <= 10; i++) {
    const target = left.clone().lerp(right, i / 10);
    // A confirmed threshold crossing may already have advanced past this probe.
    if (target.clone().sub(from).dot(direction) <= 0) continue;
    const hit = test(from, target);
    if (!("feet" in hit))
      return {
        status: hit.blockerId ? "blocked" : "support-gap",
        blocker: hit,
      };
    from = hit.feet;
  }
  return { status: "collision-verified" };
}
