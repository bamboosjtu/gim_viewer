import { describe, it, expect } from "vitest";
import { AssemblyReader } from "../assembly.js";
import { paths } from "../route.js";
import { localFrame } from "@gim/powerline-core/spatial.js";
import type { Site } from "../switch.js";
const site: Site = { id: "owner", name: "A", path: "a.cbm", coord: [0, 0, 0] };
function fixture() {
  const reads = new Map<string, number>();
  const index = new Map(
    Object.entries({
      "a.cbm": "TOWER0=b.cbm",
      "b.cbm":
        "OBJECTMODELPOINTER=main.dev\nTRANSFORMMATRIX=1,0,0,1,0,1,0,0,0,0,1,0,0,0,0,1",
      "main.dev": "SOLIDMODELS.NUM=2\nSOLIDMODEL0=a.phm\nSOLIDMODEL1=main.dev",
      "a.phm":
        "SOLIDMODELS.NUM=3\nSOLIDMODEL0=missing.mod\nSOLIDMODEL1=t.mod\nSOLIDMODEL2=t.mod\nTRANSFORMMATRIX2=1,0,0,0,0,1,0,0,0,0,1,0,4,0,0,1",
      "t.mod": "HNum,1\nH,1000,Body1\nBody1\nP,1,0,0,0\nP,2,0,0,1000\nR,1,2",
    }),
  );
  return {
    reads,
    index,
    reader: new AssemblyReader({
      resolve: (ref) => (index.has(ref) ? ref : null),
      read: async (p) => {
        reads.set(p, (reads.get(p) ?? 0) + 1);
        return new TextEncoder().encode(index.get(p));
      },
    }),
  };
}
describe("line scene", () => {
  it("retains slots, composes mixed matrix layouts and isolates a cycle and a missing file", async () => {
    const { reader, reads } = fixture();
    const v = await reader.collect(site, true, () => true);
    expect(v.items.map((i) => i.matrix[12])).toEqual([1, 5]);
    expect(v.errors).toBe(2);
    expect(v.items[0].source).toBe(v.items[1].source);
    expect(reads.get("t.mod")).toBe(1);
  });
  it("stops walking a superseded selection", async () => {
    const { reader, reads } = fixture();
    const v = await reader.collect(site, true, () => false);
    expect(v.items).toHaveLength(0);
    expect(reads.has("main.dev")).toBe(false);
  });
  it("never connects an unresolved jumper to another tower", () => {
    expect(
      paths(
        {
          id: "wire",
          path: "a",
          start: [0, 0],
          end: [0, 1],
          jump: true,
          fields: {},
        },
        localFrame([0, 0]),
      ),
    ).toEqual([]);
  });
});

import { compile } from "../compiler.js";
import { portScale } from "../placement.js";
it("selects the matching leg even when other heights reuse subleg numbers", () => {
  const data = [
    "HNum,2",
    "H,10000,Body1,Leg1",
    "H,11000,Body1,Leg2",
    "Body1",
    "P,1,0,0,12000",
    "G,C,out,0,0,12000",
    "Leg1",
    "SubLeg1",
    "HSubLeg1,0",
    "P,2,0,0,1000",
    "SubLeg2",
    "HSubLeg2,-2000",
    "P,3,0,0,3000",
    "Leg2",
    "SubLeg1",
    "HSubLeg1,0",
    "P,4,0,0,0",
    "R,1,2",
    "R,1,3",
    "R,1,4",
  ].join("\n");
  const result = compile({
    data,
    path: "t.mod",
    slot: "TOWER0",
    height: 10,
    modLeg: "0,0,0,0",
    detail: false,
  });
  const segment = [...result.templates.values()][0];
  expect(segment.kind === "line-segments" && segment.positions.length).toBe(6);
  expect(result.objects[0].localToSource[14]).toBe(-1000);
  const m = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 11, 1];
  expect(portScale(result, "out", m)).toBe(1000);
  expect(portScale(result, "missing", m)).toBeUndefined();
});
it("applies a split endpoint orientation once and preserves sag as a preview", () => {
  const endpoint = "1,0,0,2000,0,1,0,0,0,0,1,5000,0,0,0,1";
  const path = paths(
    {
      id: "w",
      path: "w",
      start: [0, 0, 1],
      end: [0, 0.002, 3],
      jump: false,
      fields: {
        "POINT0.MATRIX0": endpoint,
        "POINT1.MATRIX0": endpoint,
        "POINT0.BLHA": "0,0,1,90",
        "POINT1.BLHA": ".002,0,3,90",
      },
      sag: 2,
    },
    localFrame([0, 0, 1]),
  )[0];
  expect(path[0].y).toBeCloseTo(2);
  expect(path[0].x).toBeCloseTo(0);
  expect(path[16].z).toBeCloseTo(4);
  expect(path[32].z).toBeCloseTo(7);
});
