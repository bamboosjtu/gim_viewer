import { expect, it } from "vitest";
import * as T from "three";
import { compile } from "../compiler.js";
import { makeTower, disposeGroup, makeGround } from "../geometry.js";
import { stringPlacementScale } from "../placement.js";
import { Corridor } from "../corridor.js";

it("distinguishes metre and millimetre placements without a matching G name", () => {
  expect(stringPlacementScale(35, 52)).toBe(1000);
  expect(stringPlacementScale(35, 52000)).toBe(1);
  expect(stringPlacementScale(35, 800)).toBeUndefined();
  expect(stringPlacementScale(undefined, 52)).toBeUndefined();
});

function checkGround(mesh: T.Object3D, point: T.Vector3) {
  mesh.updateMatrixWorld(true);
  for (const side of [1, -1]) {
    const eye = point.clone().add(new T.Vector3(0, 0, 5 * side));
    const ray = new T.Raycaster(eye, new T.Vector3(0, 0, -side));
    expect(ray.intersectObject(mesh, true).length > 0).toBe(side > 0);
  }
}

it.each([false, true])(
  "shows the ground only from above in both corridor levels (batch %s)",
  (large) => {
    const c = new Corridor(
      [
        {
          id: "w",
          path: "w",
          from: "a",
          to: "b",
          start: [0, 0],
          end: [1, 1],
          fields: {},
          jump: false,
        },
      ],
      large,
    );
    c.add("a", new T.Vector3(), 0);
    c.add("b", new T.Vector3(0, 300, 0), 0);
    const p = new T.Vector3(1, 163, 0);
    checkGround(c.object, p);
    c.inspect({ id: "a", radius: 48, angle: 0 });
    checkGround(c.object, p);
    const ground = makeGround([{ x: 0, y: 0, z: 0, radius: 0 }])!;
    checkGround(ground, new T.Vector3(3, 1, 0));
    disposeGroup(ground);
    disposeGroup(c.object);
  },
);

it("retains the buried shaft, bolt projection and anchorage with distinct visibility", () => {
  const matrix = new T.Matrix4().makeTranslation(4000, 5000, 0).toArray();
  const input = [
    "type=灌注桩单桩基础\nH1=10300\nH2=0\nH3=0\nH4=0\nd=1200\nD=1200\ne1=0\ne2=0",
    "Bolt\nBoltNum=1\nBolt1=M48,185,2,36,83,2,1,110,16,1460,1,47;240,140,140,0",
  ].map((data, i) => {
    const path = i + ".mod",
      slot = "BASE0/SOLIDMODEL" + i;
    return {
      slot,
      path,
      matrix,
      exposure: 0.2,
      source: compile({ slot, path, data, detail: true }),
    };
  });
  const { group, controls, inspect } = makeTower("site", input);
  expect(controls).toHaveLength(1);
  expect(group.children).toHaveLength(2);
  const [shaft, bolts] = group.children as T.InstancedMesh<
    T.BufferGeometry,
    T.MeshStandardMaterial
  >[];
  const b = new T.Box3().setFromObject(bolts);
  expect(b.min.z).toBeCloseTo(-1.46);
  expect(b.max.z).toBeCloseTo(0.185);
  expect(new T.Box3().setFromObject(shaft).min.z).toBeCloseTo(-10.3);
  inspect(true);
  expect(shaft.material.transparent).toBe(true);
  expect(shaft.material.depthWrite).toBe(false);
  expect(bolts.material.transparent).toBe(false);
  inspect(false);
  expect(shaft.material.opacity).toBe(1);
  expect(shaft.material.depthWrite).toBe(true);
  disposeGroup(group);
});
