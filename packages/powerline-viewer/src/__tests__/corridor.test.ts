import { it, expect } from "vitest";
import * as T from "three";
import { Corridor } from "../corridor.js";
import {
  makeGround,
  disposeGroup,
  stringView,
  contactGuide,
} from "../geometry.js";
import type { Wire } from "../switch.js";
it("shares one surface between phases, and joins the selected tower patch without moving the tower", () => {
  const w: Wire = {
    path: "a",
    id: "wire",
    from: "a",
    to: "b",
    fields: {},
    start: [0, 0],
    end: [0, 1],
    jump: false,
  };
  const c = new Corridor([
    w,
    { ...w, id: "second" },
    { ...w, to: "c", jump: true },
  ]);
  const origin = new T.Vector3(0, 0, 0);
  c.add("a", origin, 2);
  c.add("b", new T.Vector3(0, 300, 20), 1);
  c.add("c", new T.Vector3(1, 0, 0), 0);
  expect(c.object.children).toHaveLength(1);
  expect([...c.adjacent("a")]).toEqual(["b"]);
  expect([...c.adjacent("b")]).toEqual(["a"]);
  const mesh = c.object.children[0] as T.Mesh<T.PlaneGeometry>;
  const p = mesh.geometry.attributes.position;
  expect(p.getY(p.count - 1)).toBe(0);
  c.inspect({ id: "a", angle: 0, radius: 48 });
  expect(p.getY(p.count - 1)).toBe(48);
  expect(p.getZ(p.count - 1)).toBe(2);
  c.mode(2);
  expect(c.object.visible).toBe(false);
  expect(origin.toArray()).toEqual([0, 0, 0]);
  c.inspect();
  expect(p.getY(p.count - 1)).toBe(0);
  disposeGroup(c.object);
});
it("holds the four local pad levels and fades to the reference around the edge", () => {
  const controls = [
    { x: 0, y: 0, z: 1, radius: 0 },
    ...[1, 2, 3, 4].map((h, i) => ({
      x: i % 2 ? 5 : -5,
      y: i > 1 ? -5 : 5,
      z: h,
      radius: 0.8,
    })),
  ];
  const mesh = makeGround(controls)!;
  const pos = mesh.geometry.attributes.position;
  expect(pos.getZ(0)).toBe(1);
  for (const q of controls) {
    let found = false;
    for (let i = 0; i < pos.count; i++)
      if (pos.getX(i) === q.x && pos.getY(i) === q.y) {
        expect(pos.getZ(i)).toBe(q.z);
        found = true;
      }
    expect(found).toBe(true);
  }
  disposeGroup(mesh);
});

it("frames both ends of a suspension string and keeps every split terminal", () => {
  const points = [
    new T.Vector3(-9, 0, 72),
    new T.Vector3(-9.25, 0, 66),
    new T.Vector3(-8.75, 0, 65.5),
  ];
  const view = stringView(points)!;
  expect(view.center.toArray()).toEqual([-9, 0, 68.75]);
  expect(view.direction.x).toBeLessThan(0);
  const guide = contactGuide(view.ports);
  const segments = guide.children[1] as T.LineSegments;
  expect(Array.from(segments.geometry.attributes.position.array)).toEqual(
    [points[0], points[1], points[0], points[2]].flatMap((v) => v.toArray()),
  );
  disposeGroup(guide);
  expect(guide.children).toHaveLength(0);
});
it("looks across horizontal tension strings, ignoring invalid or incomplete geometry", () => {
  const origin = new T.Vector3(5, 0, 42);
  const end = new T.Vector3(8, 4, 42);
  const view = stringView([origin, end])!;
  expect(view.direction.dot(end.clone().sub(origin))).toBeCloseTo(0);
  expect(stringView([origin])).toBeUndefined();
  expect(stringView([origin, new T.Vector3(NaN, 0, 0)])).toBeUndefined();
});
