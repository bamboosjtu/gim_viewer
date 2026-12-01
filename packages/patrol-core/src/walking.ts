import type { Vector3 } from "three";
import type { NavigationQueryPort, StepResult } from "./navigationQueryPort.js";

/** Advance one input tick. At a jamb or corner, try the reachable component of the intended move. */
export function walkStep(
  nav: NavigationQueryPort,
  feet: Vector3,
  delta: Vector3,
): StepResult {
  const step = (d: Vector3) => nav.step(feet, feet.clone().add(d));
  const direct = step(delta);
  if ("feet" in direct) return direct;
  if (direct.contactNormal && Math.abs(direct.contactNormal.z) < 0.2) {
    const normal = direct.contactNormal.clone().setZ(0).normalize();
    const slide = delta.clone().addScaledVector(normal, -delta.dot(normal));
    if (
      slide.lengthSq() > delta.lengthSq() * 0.01 &&
      slide.distanceToSquared(delta) > 1e-12
    ) {
      const attempt = step(slide);
      if ("feet" in attempt) return attempt;
    }
  }
  // The Blender walker tries X then Y after a blocked diagonal. Avoid testing
  // a zero displacement: standing still must never count as successful movement.
  if (Math.abs(delta.x) > 1e-6 && Math.abs(delta.y) > 1e-6) {
    const x = step(delta.clone().setY(0));
    if ("feet" in x) return x;
    const y = step(delta.clone().setX(0));
    if ("feet" in y) return y;
  }
  return direct;
}
