import { Box3, BoxGeometry, Matrix4, Vector3 } from "three";
import { expect, it } from "vitest";
import {
  barrierSection,
  buildPatrolAsset,
  crossBarrier,
  solvePatrolStep,
  type PlacedAsset,
} from "../../collision.js";

const point = (x: number, y: number, z: number) => new Vector3(x, y, z);
function solid(
  id: string,
  center: Vector3,
  size: Vector3,
  support = false,
  angle = 0,
): PlacedAsset {
  const mesh = new BoxGeometry(size.x, size.y, size.z);
  const matrix = new Matrix4().makeRotationZ(angle).setPosition(center);
  return {
    id,
    support,
    matrix,
    inverse: matrix.clone().invert(),
    mirror: false,
    asset: buildPatrolAsset([
      {
        positions: Float32Array.from(mesh.attributes.position.array),
        indices: Uint32Array.from(mesh.index!.array),
        matrix: new Matrix4().toArray(),
      },
    ]),
  };
}
function scene(assets: PlacedAsset[]) {
  const rows = new Map(assets.map((row) => [row.id, row]));
  const step = (a: Vector3, b: Vector3) =>
    solvePatrolStep(
      rows,
      new Box3().setFromPoints([a, b]).expandByScalar(2),
      a,
      b,
    );
  const stand = (p: Vector3) => {
    const h = step(p, p);
    return "feet" in h ? h : undefined;
  };
  return { stand, step, nearby: () => rows };
}
const balcony = solid("balcony", point(0, -1.5, 5.9), point(6, 3.2, 0.2), true);
const rail = solid("rail", point(0, 0, 6.6), point(4, 0.05, 1.2));
const ground = solid("ground", point(0, 0, -0.1), point(12, 12, 0.2), true);
const feet = point(0, -0.65, 6);
it("keeps the balcony edge solid for normal walking and lands an explicit crossing on the actual lower floor", () => {
  const { step, stand, nearby } = scene([balcony, rail, ground]);
  expect(step(feet, point(0, -0.1, 6))).toHaveProperty("blockerId", "rail");
  const section = barrierSection(rail, feet, 0)!;
  expect(section.crest).toBeCloseTo(7.2);
  const next = crossBarrier(feet, section, nearby, stand);
  expect(next?.sourceId).toBe("ground");
  expect(next?.feet.y).toBeGreaterThan(0.27);
  expect(next?.feet.z).toBeCloseTo(0);
  expect(barrierSection(rail, feet, Math.PI)).toBeUndefined();
});
it("rejects a void, an intervening solid on descent, an obstructed opening or an over-height railing", () => {
  const cut = barrierSection(rail, feet, 0)!;
  for (const objects of [
    [],
    [ground, solid("canopy", point(0, 1, 3), point(3, 2, 0.2))],
    [ground, solid("wall", point(0, 0.25, 7), point(3, 0.1, 3))],
    [solid("distant floor", point(0, 0, -4), point(12, 12, 0.2), true)],
  ]) {
    const { nearby, stand } = scene([balcony, rail, ...objects]);
    expect(crossBarrier(feet, cut, nearby, stand)).toBeUndefined();
  }
  expect(
    barrierSection(solid("tall", point(0, 0, 7), point(4, 0.05, 2)), feet, 0),
  ).toBeUndefined();
});
it("uses rail triangles at the crossing, including a diagonal rail, without targeting the empty part of its bounds", () => {
  const diagonal = solid(
    "diagonal",
    point(0, 0, 6.6),
    point(3, 0.06, 1.2),
    false,
    Math.PI / 4,
  );
  expect(barrierSection(diagonal, feet, 0)?.far).toBeCloseTo(
    0.65 + Math.SQRT2 * 0.03,
    4,
  );
  expect(
    barrierSection(diagonal, point(0.75, -0.85, 6), Math.PI / 2),
  ).toBeUndefined();
});
it("walks up, across and down a local pad in both directions with floor underneath; a higher obstacle, wall or void blocks", () => {
  const pad = solid("pad", point(0, 0, -0.25), point(1, 0.35, 0.6));
  const { step } = scene([ground, pad]);
  for (const sign of [-1, 1]) {
    let p = point(0, -0.8 * sign, 0),
      top = 0;
    for (let i = 0; i < 64; i++) {
      const hit = step(p, p.clone().add(point(0, 0.025 * sign, 0)));
      expect(hit).toHaveProperty("feet");
      if (!("feet" in hit)) return;
      p = hit.feet;
      top = Math.max(top, p.z);
    }
    expect(top).toBeCloseTo(0.05);
    expect(p.z).toBeCloseTo(0);
  }
  const a = point(0, -0.23, 0),
    b = point(0, 0, 0);
  expect(scene([pad]).step(a, b)).toHaveProperty("reason");
  expect(
    scene([ground, solid("box", point(0, 0, 0.2), point(1, 0.3, 0.4))]).step(
      a,
      b,
    ),
  ).toHaveProperty("blockerId", "box");
  expect(
    scene([
      ground,
      pad,
      solid("wall", point(0, 0.1, 1), point(1, 0.1, 2)),
    ]).step(a, b),
  ).toHaveProperty("blockerId", "wall");
});
