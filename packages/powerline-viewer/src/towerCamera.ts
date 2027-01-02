import * as T from "three";

const up = new T.Vector3(0, 1, 0);
const eyeHeight = 1.65;

/** Local ENU bounds, with a standing observer in the host's Y-up frame. */
export function towerCamera(
  box: T.Box3,
  ground: number,
  angle: number,
  frame: T.Quaternion,
  aspect: number,
  tangent: number,
  foot: boolean,
) {
  const center = box.getCenter(new T.Vector3());
  // Aim at the visible part of the structure. Keep the whole buried extent
  // in the frustum so orbiting below grade does not require another fit.
  center.z = foot ? ground + 1 : (Math.max(ground, box.min.z) + box.max.z) / 2;
  const target = center.applyQuaternion(frame);
  const horizontal = new T.Vector3(0.8, -1, 0)
    .applyAxisAngle(new T.Vector3(0, 0, 1), angle)
    .applyQuaternion(frame)
    .setY(0)
    .normalize();
  const right = new T.Vector3().crossVectors(up, horizontal);
  const dy = ground + eyeHeight - target.y;
  const offset = new T.Vector3();
  let range = 12;
  // Horizontal distance alone may change. Fit both the near and far corners
  // after each pitch adjustment, without lifting the eye above ground.
  for (let pass = 0; pass < 5; pass++) {
    const view = horizontal.clone().multiplyScalar(range).setY(dy);
    const distance = view.length();
    view.normalize();
    const vertical = new T.Vector3().crossVectors(view, right);
    let required = distance;
    for (const x of [box.min.x, box.max.x])
      for (const y of [box.min.y, box.max.y])
        for (const z of [box.min.z, box.max.z]) {
          offset.set(x, y, z).applyQuaternion(frame).sub(target);
          const span = Math.max(
            Math.abs(offset.dot(right)) / aspect,
            Math.abs(offset.dot(vertical)),
          );
          required = Math.max(
            required,
            offset.dot(view) + (1.15 * span) / tangent,
          );
        }
    if (required <= distance) break;
    range = Math.sqrt(required * required - dy * dy);
  }
  const eye = target
    .clone()
    .addScaledVector(horizontal, range)
    .setY(ground + eyeHeight);
  return { eye, target, distance: eye.distanceTo(target) };
}
