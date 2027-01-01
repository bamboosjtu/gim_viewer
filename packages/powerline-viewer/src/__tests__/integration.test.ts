import { surroundings } from "../context.js";
import { AssemblyReader } from "../assembly.js";
import { vi } from "vitest";
// @vitest-environment node
import { it, expect } from "vitest";
import { parsePowerlineModResult } from "@gim/gim-sdk/parser";
import { compile } from "../compiler.js";
import { examples, record } from "./foundationCases.js";
import { decodeHeight, sampleHeight, residual } from "../terrain.js";
import * as T from "three";
import { profiles } from "../profile.js";
import { overview } from "../route.js";
import { disposeGroup } from "../geometry.js";
import type { LineInput } from "../switch.js";

for (const [table, type, s] of examples)
  it(
    "B." +
      table +
      " " +
      type +
      " produces bounded mesh geometry from uppercase TYPE",
    () => {
      const data = record(type, s);
      const raw = parsePowerlineModResult(data, "a.mod");
      expect(raw.diagnostics).toEqual([]);
      const result = compile({
        path: "a.mod",
        slot: "BASE0",
        data,
        detail: true,
      });
      expect(result.diagnostics).toEqual([]);
      expect(result.templates.size).toBeGreaterThan(0);
      for (const o of result.objects)
        expect(o.localToSource.every(Number.isFinite)).toBe(true);
    },
  );
it("rejects an ambiguous declaration and reports an incomplete rack", () => {
  expect(
    parsePowerlineModResult("TYPE=台阶基础\ntype=掏挖基础", "a").status,
  ).toBe("partial");
  expect(
    parsePowerlineModResult("TYPE=装配式金属支架型基础\nn1=1000000", "a")
      .status,
  ).toBe("partial");
});
it("keeps no-data distinct from an elevation of zero, and pins engineered endpoints", async () => {
  const b = new Uint8Array(45000);
  const dv = new DataView(b.buffer);
  dv.setInt16(0, -21, true);
  dv.setInt16(44998, -32768, true);
  const stream = new Blob([b])
    .stream()
    .pipeThrough(new CompressionStream("deflate"));
  const tile = await decodeHeight(stream);
  expect(sampleHeight(tile, 0, 0)).toBe(-21);
  expect(sampleHeight(tile, 0.5, 0.5)).toBe(0);
  expect(sampleHeight(tile, 1, 1)).toBeUndefined();
  const p = new T.Vector3(),
    q = new T.Vector3(1, 0, 0);
  const f = (x: number) => 100 + x * x * 4;
  expect(residual(f, p, q, p, 0)).toBe(0);
  expect(residual(f, p, q, q, 1)).toBe(0);
  expect(residual(f, p, q, new T.Vector3(0.5, 0, 0), 0.5)).toBe(-1);
  expect(residual(() => undefined, p, q, q, 0.3)).toBe(0);
});
function chain(n: number): LineInput {
  const sites: LineInput["sites"] = Array.from({ length: n }, (_, i) => ({
    id: String(i),
    path: String(i),
    name: String(i),
    coord: [0, i * 0.003, 8],
    ground: i % 4,
  }));
  const wires = sites.slice(1).map((q, i) => ({
    id: "w" + i,
    from: sites[i].id,
    to: q.id,
    start: sites[i].coord,
    end: q.coord,
    fields: {},
    path: "w" + i,
    jump: false,
  }));
  return { sites, wires, crosses: [], select: () => {} };
}
it("does not bridge disconnected components, forks, phases or jumpers", () => {
  const input = chain(6);
  input.wires.splice(2, 1);
  input.wires.push(
    { ...input.wires[0] },
    { ...input.wires[1], jump: true, to: "4" },
  );
  const route = overview(input);
  expect(profiles(route).map((l) => l.list.length)).toEqual([3, 3]);
  input.wires.push({ ...input.wires[1], to: "5" });
  const branch = overview(input);
  expect(profiles(branch)).toHaveLength(4);
  disposeGroup(route.root);
  disposeGroup(branch.root);
});
it("streams distant blocks and reclaims split geometry after leaving the view", () => {
  const route = overview(chain(560)),
    blocks = route.blocks!;
  expect(blocks.count).toBeGreaterThan(12);
  const camera = new T.PerspectiveCamera(60, 1, 1, 500000);
  camera.position.z = 1800;
  const near = blocks.update(camera);
  expect(near.resident).toBeGreaterThan(0);
  const high = route.root.children.length;
  camera.position.z = 120000;
  expect(blocks.update(camera).resident).toBe(0);
  expect(route.root.children.length).toBeLessThan(high);
  expect(route.byId.has("w558")).toBe(true);
  disposeGroup(route.root);
});

it("reads B.46 bolt dimensions without inventing fields for short records", () => {
  const v = parsePowerlineModResult(
    "BOLT\nM56,200,2,40,90,1,1,100,12,1300,1,80,150,500,-500,0\n100,200,300,M22,35#",
    "bolt.mod",
  );
  expect(v.status).toBe("partial");
  expect(v.value?.records).toMatchObject({
    bolts: [
      {
        projectionMm: 200,
        anchorMm: 1300,
        position: { x: 500, y: -500, z: 0 },
      },
    ],
  });
});
it("keeps confirmed local point-line furniture in its own frame", () => {
  const source = compile({
    data: "CODE=10\nPOINTNUM=2\nPOINT1=1,10,20,30\nPOINT2=2,30,20,35\nLINENUM=1\nLINE1=1,2",
    path: "m.mod",
    slot: "SUBDEVICE0",
    role: "DRAINAGE_CANALS",
    detail: true,
  });
  expect(source.templates.size).toBe(1);
});
it("returns detailed ground to the shared batch and preserves the engineered anchors", () => {
  const r = overview(chain(560));
  const count = r.corridor.object.children.length;
  expect(count).toBeLessThan(100);
  r.corridor.relief("2", (_, y) => Math.sin(y / 50) * 12);
  expect(r.corridor.object.children.length).toBe(count + 2);
  const trace = r.corridor.trace("2", "3");
  expect(trace[0].z).toBeCloseTo(-6);
  expect(trace.at(-1)?.z).toBeCloseTo(-5);
  r.corridor.relief();
  expect(r.corridor.object.children.length).toBe(count);
  disposeGroup(r.root);
});

it("keeps one skeleton when a camera change requeues its pending read", async () => {
  const route = overview(chain(520));
  const reader = new AssemblyReader({
    resolve: () => null,
    read: async () => new Uint8Array(),
  });
  const collect = vi
    .spyOn(reader, "collect")
    .mockResolvedValue({ items: [], errors: 0 });
  vi.stubGlobal("document", { hidden: false });
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) =>
    queueMicrotask(cb),
  );
  const visible = surroundings(
    reader,
    route,
    new AbortController().signal,
    () => {},
  );
  try {
    visible.update([2]);
    visible.update([2]);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(collect).toHaveBeenCalledTimes(1);
    visible.update([]);
    expect(
      route.root.children.filter((o) => o.userData.id === "2"),
    ).toHaveLength(0);
  } finally {
    visible.dispose();
    reader.dispose();
    disposeGroup(route.root);
    vi.unstubAllGlobals();
  }
});
