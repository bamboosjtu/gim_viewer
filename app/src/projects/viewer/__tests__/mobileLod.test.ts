import { afterEach, expect, it, vi } from "vitest";
import {
  Box3,
  Group,
  Matrix4,
  PerspectiveCamera,
  Raycaster,
  Vector3,
} from "three";
import type { FragmentsModel } from "@thatopen/fragments";
import { DevLodState, MobileLodView } from "../devLod";
import { DevDrawGroup } from "../devDrawGroups";
import { IfcTiers } from "../ifcTiers";
import type { IfcDetailId, IfcDetailReply } from "../ifcDetailProtocol";
import { IfcDetailSource } from "../ifcDetailSource";
import { WorkActivity } from "../workActivity";

const mat = new Matrix4();
function view(distance: number) {
  const camera = new PerspectiveCamera(60, 1, 0.01, 500);
  camera.position.z = distance;
  return new MobileLodView(camera, 400, 400);
}
const root = (id: string, x: number) => ({
  id,
  sourceId: id,
  sourceContextId: id,
  devPath: "a.dev",
  name: id,
  placementMatrix: new Matrix4().makeTranslation(x, 0, 0).toArray(),
});
const roots = [root("one", 0), root("two", 1000)];
function devDraw(instances = roots) {
  return new DevDrawGroup(
    {
      path: "a.dev",
      lod: 0,
      bytes: 72,
      visited: 1,
      missing: 0,
      retryable: false,
      diagnostics: [],
      parts: [{ meshKey: "t", assemblyPath: "solid:0", matrix: mat.toArray() }],
      meshes: new Map([
        [
          "t",
          {
            positions: new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0]),
            normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
          },
        ],
      ]),
    },
    instances,
  );
}
it("changes the visible occurrence independently, keeps a pickable base until ready and discards stale detail", () => {
  const parent = new Group(),
    state = new DevLodState(parent),
    base = devDraw(),
    set = { path: "a.dev", roots };
  parent.add(base.object);
  state.addBase(set, base);
  expect(state.camera(view(100))).toBe(false);
  expect(state.pending).toBe(false);
  expect(state.camera(view(10))).toBe(false);
  expect(state.take(false)?.lod).toBe(1);
  expect(state.targets(set, 1)).toEqual([roots[0]]);
  const ray = new Raycaster(new Vector3(0.3, 0.3, 4), new Vector3(0, 0, -1));
  expect(base.pick(ray)?.identity.root).toBe("one");
  state.fine(new Set(["one"]));
  state.install(set, 1, devDraw([roots[0]]));
  expect(state.counts()).toEqual({ l1: 0, l2: 0 });
  expect(state.take(true)?.lod).toBe(2);
  const fine = devDraw([roots[0]]);
  state.install(set, 2, fine);
  expect(base.pick(ray)).toBeUndefined();
  expect(fine.pick(ray)?.identity.root).toBe("one");
  expect(state.counts()).toEqual({ l1: 0, l2: 1 });
  expect(state.setRefining(false)).toBe(true);
  expect(base.pick(ray)?.identity.root).toBe("one");
  expect(state.counts()).toEqual({ l1: 0, l2: 0 });
  expect(state.setRefining(true)).toBe(false);
  expect(state.take(true)?.lod).toBe(2);
  state.install(set, 2, devDraw([roots[0]]));
  expect(state.camera(view(100))).toBe(false);
  expect(state.fine(new Set())).toBe(true);
  expect(state.counts()).toEqual({ l1: 0, l2: 0 });
  expect(base.pick(ray)?.identity.root).toBe("one");
  state.camera(view(10));
  expect(state.take(false)?.lod).toBe(1);
  state.install(set, 1, devDraw([roots[0]]));
  expect(state.camera(view(100))).toBe(true);
  expect(state.camera(view(100))).toBe(false);
  state.dispose();
  base.dispose();
  expect(parent.children).toHaveLength(0);
});
it("hides the outline for an authoritative empty fine result and can retry a root without a drawable base", () => {
  const state = new DevLodState(new Group()),
    set = { path: "a.dev", roots },
    base = devDraw(),
    ray = new Raycaster(new Vector3(0.3, 0.3, 3), new Vector3(0, 0, -1));
  state.addBase(set, base);
  state.fine(new Set(["one"]));
  state.install(set, 2, devDraw([]), ["one"]);
  expect(base.pick(ray)).toBeUndefined();
  state.fine(new Set());
  expect(base.pick(ray)?.identity.root).toBe("one");
  state.addBase(set);
  state.fine(new Set(["two"]));
  expect(state.take(true)?.set).toBe(set);
  state.dispose();
  base.dispose();
});
vi.mock("../../../native/projectSource", () => ({
  systemMemoryBytes: async () => null,
}));
afterEach(() => {
  vi.restoreAllMocks();
});
function reply(ids: IfcDetailId[]): IfcDetailReply {
  return {
    meshes: new Map([
      [
        1,
        {
          vertices: new Float32Array([
            0, 0, 0, 0, 0, 1, 2, 0, 0, 0, 0, 1, 0, 2, 0, 0, 0, 1,
          ]),
          indices: new Uint32Array([0, 1, 2]),
        },
      ],
    ]),
    objects: ids.map((id) => ({
      ...id,
      parts: [
        { geometryId: 1, matrix: mat.toArray(), color: [0.8, 0.7, 0.6, 1] },
      ],
    })),
  };
}
async function site(guids = ["one", "two"]) {
  const parent = new Group(),
    object = new Group();
  parent.add(object);
  const model = {
    object,
    getItemsIdsWithGeometry: async () => [4, 6],
    getItemsOfCategories: async () => ({}),
    getGuidsByLocalIds: async () => guids,
    getBoxes: async () =>
      [0, 1000].map(
        (x) => new Box3(new Vector3(x, 0, 0), new Vector3(x + 1, 1, 1)),
      ),
  } as unknown as FragmentsModel;
  const activity = new WorkActivity(),
    problem = vi.fn();
  const tiers = new IfcTiers(
    "sha",
    activity,
    async () => new ArrayBuffer(1),
    2048,
    () => {},
    () => {},
    problem,
  );
  await tiers.register(
    "m",
    "a.ifc",
    model,
    mat,
    [4, 6].map((id, i) => ({
      kind: "ifc",
      sourceId: "row" + id,
      modelId: "m",
      expressId: id,
      globalId: guids[i],
    })),
  );
  return { tiers, problem, parent };
}
it("binds L1 and explicit L2 to the original IFC object, restores gross geometry on leaving the region", async () => {
  const objects = vi
    .spyOn(IfcDetailSource.prototype, "objects")
    .mockImplementation(async (_path, _lod, ids) => reply(ids));
  const { tiers, parent } = await site();
  tiers.camera(view(100));
  expect(objects).not.toHaveBeenCalled();
  tiers.camera(view(8));
  await vi.waitFor(() => expect(tiers.counts()).toEqual({ lod1: 1, lod2: 0 }));
  expect(objects).toHaveBeenCalledWith("a.ifc", 1, [
    { expressId: 4, globalId: "one" },
  ]);
  tiers.fine({ modelId: "m", expressId: 4 });
  await vi.waitFor(() => expect(tiers.counts()).toEqual({ lod1: 0, lod2: 1 }));
  expect(tiers.hides("m", 4)).toBe(true);
  expect(tiers.hides("m", 6)).toBe(false);
  const ray = new Raycaster(new Vector3(0.25, 0.25, 5), new Vector3(0, 0, -1));
  expect(tiers.pick(ray)?.identity).toMatchObject({
    modelId: "m",
    expressId: 4,
  });
  tiers.setMemoryPressure(true);
  expect(tiers.hidden("m")).toEqual([]);
  expect(tiers.pick(ray)).toBeUndefined();
  tiers.setMemoryPressure(false);
  await vi.waitFor(() => expect(tiers.counts()).toEqual({ lod1: 0, lod2: 1 }));
  tiers.camera(view(100));
  tiers.fine();
  expect(tiers.hidden("m")).toEqual([]);
  expect(tiers.pick(ray)).toBeUndefined();
  tiers.dispose();
  expect(parent.children).toHaveLength(1);
});
it("keeps usable L0 when the original object is ambiguous, fails or returns after a view change", async () => {
  const objects = vi
    .spyOn(IfcDetailSource.prototype, "objects")
    .mockRejectedValue(Error("bad object"));
  const duplicate = await site(["same", "same"]);
  duplicate.tiers.camera(view(8));
  expect(objects).not.toHaveBeenCalled();
  duplicate.tiers.dispose();
  const { tiers, problem } = await site();
  tiers.camera(view(8));
  await vi.waitFor(() => expect(problem).toHaveBeenCalled());
  expect(tiers.hidden("m")).toEqual([]);
  let finish!: () => void;
  objects.mockImplementation(
    (_p, _l, ids) =>
      new Promise((ok) => {
        finish = () => ok(reply(ids));
      }),
  );
  tiers.fine({ modelId: "m", expressId: 4 });
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  tiers.camera(view(100));
  tiers.fine();
  finish();
  await new Promise((r) => setTimeout(r, 10));
  expect(tiers.hidden("m")).toEqual([]);
  expect(tiers.counts()).toEqual({ lod1: 0, lod2: 0 });
  tiers.dispose();
});
