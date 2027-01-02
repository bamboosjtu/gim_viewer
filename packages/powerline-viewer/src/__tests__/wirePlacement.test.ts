import { expect, it } from "vitest";
import type { LineInput, Wire } from "../switch.js";
import { overview } from "../route.js";
import { profiles } from "../profile.js";

const matrix = (x: number, y: number, z: number) =>
  [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1].join(",");

function example(angle: number): LineInput {
  const start: Wire["start"] = [0, 0, 100],
    end: Wire["end"] = [0, 0.002, 108];
  const fields = {
    "POINT0.BLHA": "0,0,100," + angle,
    "POINT1.BLHA": ".002,0,108," + angle,
    "POINT0.MATRIX0": matrix(6, 1, 20),
    "POINT1.MATRIX0": matrix(6, -1, 20),
  };
  const single: Wire = {
    id: "s",
    path: "s",
    start,
    end,
    from: "a",
    to: "b",
    jump: false,
    fields,
  };
  const double: Wire = {
    ...single,
    id: "d",
    path: "d",
    spacing: 450,
    fields: {
      ...fields,
      SPLIT: "2",
      "POINT0.MATRIX1": matrix(6.5, 1, 20),
      "POINT1.MATRIX1": matrix(6.5, -1, 20),
    },
  };
  return {
    sites: [
      { id: "a", name: "A", path: "a", coord: start, angle },
      { id: "b", name: "B", path: "b", coord: end, angle },
    ],
    wires: [single, double],
    crosses: [],
    select() {},
  };
}

it.each([0, 90, 450])(
  "keeps tower X transverse and shares the same endpoint frame at %i degrees",
  (angle) => {
    const input = example(angle);
    const route = overview(input);
    const [single, double] = profiles(route)[0].list[0].wires;
    expect(input.sites[0].angle).toBe(angle);
    expect(route.sites[0].angle! % 360).toBe(0);
    const [a, b] = route.build(single)[0];
    expect(a.x).toBeCloseTo(6);
    expect(a.y).toBeCloseTo(1);
    expect(a.z).toBe(20);
    expect(b.y).toBeCloseTo(route.locations[1].y - 1);
    expect(b.z).toBe(28);
    const lanes = route.build(double);
    expect(lanes).toHaveLength(2);
    expect(lanes[0][0].distanceTo(lanes[1][0])).toBeCloseTo(0.5);
    expect(route.build(double, true)[0]).toEqual(lanes[0]);
  },
);

it("does not infer a unit from an unrelated site or conflicting evidence", () => {
  const input = example(0);
  const [single, double] = input.wires;
  const other = { ...double, from: "unknown", to: "unknown" };
  input.wires = [single, other];
  expect(overview(input).build(single)[0][0].z).toBe(0);
  input.wires = [
    single,
    double,
    {
      ...double,
      fields: {
        ...double.fields,
        "POINT0.MATRIX0": matrix(6000, 1000, 20000),
        "POINT0.MATRIX1": matrix(6500, 1000, 20000),
        "POINT1.MATRIX0": matrix(6000, -1000, 20000),
        "POINT1.MATRIX1": matrix(6500, -1000, 20000),
      },
    },
  ];
  const route = overview(input);
  expect(route.build(single)[0][0].z).toBe(0);
  expect(route.build(double)[0][0].z).toBe(20);
  expect(route.build(input.wires[2])[0][0].z).toBe(20);
});

it("applies the local offset once, even without a sag extension", () => {
  const input = example(90);
  input.sites[1].coord =
    input.wires[0].end =
    input.wires[1].end =
      [-0.002, 0, 108];
  const route = overview(input);
  const a = route.build(input.wires[0])[0][0];
  expect(a.x).toBeCloseTo(-1);
  expect(a.y).toBeCloseTo(6);
  expect(a.z).toBe(20);
});

it("shares a declared jumper frame without rebinding a conflicting string owner", () => {
  const input = example(90);
  const wire = input.wires[0];
  wire.end = wire.start;
  wire.jump = true;
  wire.fields = {
    ...wire.fields,
    "POINT1.BLHA": wire.fields["POINT0.BLHA"],
  };
  const route = overview(input);
  const [a, b] = route.build(wire)[0];
  expect(a.z).toBe(20);
  expect(b.x).toBeCloseTo(6);
  expect(b.y).toBeCloseTo(-1);
  expect(wire.to).toBe("b");
  expect(profiles(route)[0].list[0].wires).toEqual([input.wires[1]]);
  wire.fields = { ...wire.fields, "POINT1.BLHA": "0,0,100,0" };
  expect(overview(input).build(wire)).toHaveLength(0);
});
