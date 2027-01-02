import { expect, it } from "vitest";
import * as T from "three";
import { towerCamera } from "../towerCamera.js";

it.each([0.48, 1, 1.85])(
  "frames a tower from the local standing height at aspect %f",
  (aspect) => {
    const frame = new T.Quaternion().setFromAxisAngle(
      new T.Vector3(1, 0, 0),
      -Math.PI / 2,
    );
    for (const foot of [false, true])
      for (const level of [-121, 202]) {
        const box = new T.Box3(
          new T.Vector3(125, -468, level - 13),
          new T.Vector3(156, -444, level + (foot ? 6 : 82)),
        );
        const camera = new T.PerspectiveCamera(42, aspect, 0.1, 10000);
        const { eye, target, distance } = towerCamera(
          box,
          level,
          1.2,
          frame,
          aspect,
          Math.tan((21 * Math.PI) / 180),
          foot,
        );
        expect(eye.y).toBeCloseTo(level + 1.65);
        expect(distance).toBeCloseTo(eye.distanceTo(target));
        if (!foot) expect(target.y).toBeGreaterThan(eye.y);
        camera.position.copy(eye);
        camera.lookAt(target);
        camera.updateMatrixWorld();
        for (const x of [box.min.x, box.max.x])
          for (const y of [box.min.y, box.max.y])
            for (const z of [box.min.z, box.max.z]) {
              const p = new T.Vector3(x, y, z)
                .applyQuaternion(frame)
                .project(camera);
              expect(
                Math.max(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z)),
              ).toBeLessThan(1);
            }
      }
  },
);
