import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Box3, Group, PerspectiveCamera, Vector3 } from "three";
import { IfcLayer } from "../ifcLayer";
import { DevLayer } from "../devLayer";
import type { DevTemplate } from "../../geometry/devTemplate";
import { WorkActivity } from "../workActivity";

const fakes = vi.hoisted(() => ({
  convert: vi.fn(),
  load: vi.fn(),
  abort: vi.fn(),
  disposeModel: vi.fn(),
  save: vi.fn(),
  read: vi.fn(),
  cacheLoad: vi.fn(),
  memory: vi.fn(),
  devCompile: vi.fn(),
}));
vi.mock("../ifcWorkerPort", () => ({ convertIfcSource: fakes.convert }));
vi.mock("../../geometry/devWorker", () => ({
  DevWorker: class {
    compile = fakes.devCompile;
    dispose() {}
  },
}));
vi.mock("../../../native/projectSource", () => ({
  sourceBytes: fakes.read,
  systemMemoryBytes: fakes.memory,
}));
vi.mock("../../semantic/cache", () => ({
  createSemanticCache: () => ({
    load: fakes.cacheLoad,
    save: fakes.save,
    flush: async () => {},
    close: async () => {},
  }),
}));
vi.mock("@thatopen/fragments", () => ({
  FragmentsModels: class {
    settings = {};
    load = fakes.load;
    abort = fakes.abort;
    disposeModel = fakes.disposeModel;
    async dispose() {}
    async update() {}
  },
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((ok) => {
    resolve = ok;
  });
  return { promise, resolve };
}
function model() {
  return {
    box: new Box3(new Vector3(), new Vector3(1, 1, 1)),
    getCoordinates: async () => [6, 3, -2, 1, 0, 0, 0, 1, 0],
    object: new Group(),
    tiles: new Map(),
    onViewUpdated: { add() {}, remove() {} },
  };
}
function site(
  activity: WorkActivity,
  mount: () => void,
  paths = ["a.ifc", "b.ifc"],
  sizes: number[] = [],
) {
  const entries = paths.map((path, id) => ({
    path,
    id,
    bytes: sizes[id] ?? 1,
  }));
  return new IfcLayer(
    paths,
    entries,
    [],
    { id: "s", sourceSha256: "sha", generation: 1 },
    new PerspectiveCamera(),
    activity,
    mount,
    () => {},
    () => {},
  );
}
beforeEach(() => {
  vi.resetAllMocks();
  fakes.read.mockResolvedValue(new ArrayBuffer(1));
  fakes.convert.mockResolvedValue(new Uint8Array([1]));
  fakes.load.mockImplementation(async () => model());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("defers an unaffordable allocation and opens smaller cached fragments even for a multi-GiB source", async () => {
  fakes.memory.mockResolvedValue(1024);
  fakes.cacheLoad.mockImplementation((domain: string) =>
    domain.includes("over.ifc") ? undefined : new Uint8Array([1]),
  );
  const layer = site(
    new WorkActivity(),
    vi.fn(),
    ["over.ifc", "nested/large.IFC", "small.ifc"],
    [2048, 5 * 1024 ** 3, 1],
  );
  await layer.start(() => {});
  expect(layer.progress).toMatchObject({
    expected: 3,
    processed: 3,
    loaded: 2,
    cached: 2,
    deferred: 1,
    failed: 0,
  });
  expect(layer.progress.diagnostics).toEqual([
    expect.stringContaining("over.ifc"),
  ]);
  expect(fakes.read).not.toHaveBeenCalled();
  await layer.dispose();
});

it("keeps DEV progressing during the IFC tail and serializes publication after the anchor", async () => {
  const order: string[] = [];
  const activity = new WorkActivity();
  const saved = deferred<void>(),
    resumeDev = deferred<void>(),
    nextIfcStarted = deferred<void>(),
    nextIfc = deferred<Uint8Array>();
  fakes.save.mockReturnValue(saved.promise);
  fakes.convert.mockResolvedValueOnce(new Uint8Array([1]));
  fakes.convert.mockImplementationOnce(() => {
    nextIfcStarted.resolve();
    return nextIfc.promise;
  });
  const layer = site(activity, () => {
    order.push(layer.progress.anchor!);
  });
  let devJob: Promise<void> | undefined;
  const loading = layer.start(() => {
    devJob = activity.run(async () => {
      order.push("DEV");
      await resumeDev.promise;
    });
  });
  await nextIfcStarted.promise;
  expect(fakes.convert).toHaveBeenCalledTimes(2);
  expect(fakes.load).toHaveBeenCalledTimes(1);
  expect(layer.progress.matrix?.slice(12, 15)).toEqual([6, 3, -2]);
  resumeDev.resolve();
  await devJob;
  await activity.run(async () => {
    order.push("next DEV");
  });
  nextIfc.resolve(new Uint8Array([1]));
  await loading;
  expect(order).toEqual(["a.ifc", "DEV", "next DEV", "a.ifc"]);
  expect(layer.progress.loaded).toBe(2);
  saved.resolve();
  await layer.dispose();
});

it("mounts the real anchor early and registers IFC object addresses when semantics arrive", async () => {
  const indexed = vi.fn(async () => []);
  fakes.load.mockImplementation(async () => ({
    ...model(),
    getItemsIdsWithGeometry: indexed,
    getItemsOfCategories: async () => ({}),
  }));
  fakes.load.mockResolvedValueOnce({ ...model(), box: new Box3() });
  const mount = vi.fn();
  const layer = site(new WorkActivity(), mount, [
    "empty.ifc",
    "a.ifc",
    "b.ifc",
  ]);
  const anchor = deferred<void>();
  const loading = layer.start(() => anchor.resolve(), true);
  await anchor.promise;
  expect(mount).toHaveBeenCalledTimes(1);
  expect(fakes.convert).toHaveBeenCalledTimes(2);
  expect(indexed).not.toHaveBeenCalled();
  const firstModelId = fakes.load.mock.calls[1][1].modelId as string;
  layer.bindSources([
    {
      kind: "ifc",
      sourceId: "entity",
      modelId: firstModelId,
      expressId: 12,
      globalId: "guid",
    },
  ]);
  await vi.waitFor(() => expect(indexed).toHaveBeenCalledOnce());
  layer.continueLoading();
  await loading;
  expect(mount).toHaveBeenCalledTimes(2);
  await layer.dispose();
});

it("reconsiders an early IFC rejected under memory pressure once semantics settles", async () => {
  fakes.memory.mockResolvedValueOnce(0).mockResolvedValue(1024);
  const mount = vi.fn();
  const layer = site(new WorkActivity(), mount, ["a.ifc"]);
  const loading = layer.start(() => {}, true);
  await vi.waitFor(() => expect(fakes.memory).toHaveBeenCalledOnce());
  expect(fakes.convert).not.toHaveBeenCalled();
  expect(layer.progress).toMatchObject({ processed: 0, deferred: 0 });
  layer.continueLoading();
  await loading;
  expect(layer.progress).toMatchObject({
    processed: 1,
    loaded: 1,
    deferred: 0,
  });
  expect(mount).toHaveBeenCalledOnce();
  await layer.dispose();
});

it("lets ready IFC reach the scene while a DEV assembly is still compiling", async () => {
  const compiling = deferred<void>();
  const template = deferred<{ template: DevTemplate; cached: boolean }>();
  fakes.devCompile.mockImplementation(() => {
    compiling.resolve();
    return template.promise;
  });
  const activity = new WorkActivity();
  const dev = new DevLayer(
    [
      {
        id: "root",
        sourceId: "root",
        sourceContextId: "root",
        devPath: "a.dev",
        name: "root",
        placementMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      },
    ],
    [],
    { id: "s", sourceSha256: "sha", generation: 1 },
    activity,
    () => {},
    2048,
  );
  dev.start();
  await compiling.promise;
  const mounted = vi.fn(),
    layer = site(activity, mounted, ["a.ifc"]);
  await layer.start(() => {});
  expect(mounted).toHaveBeenCalledOnce();
  expect(dev.progress.processed).toBe(0);
  template.resolve({
    cached: false,
    template: {
      path: "a.dev",
      lod: 0,
      parts: [],
      meshes: new Map(),
      diagnostics: [],
      missing: 0,
      bytes: 0,
      retryable: false,
      visited: 1,
    },
  });
  await vi.waitFor(() => expect(dev.progress.processed).toBe(1));
  dev.dispose();
  await layer.dispose();
});

it("keeps ambiguous logical IFC identities unpublished and still loads unique siblings", async () => {
  const activity = new WorkActivity(),
    mounted = vi.fn(),
    allowDev = vi.fn();
  const layer = site(activity, mounted, ["Ä.ifc", "ä.ifc", "unique.ifc"]);
  await layer.start(allowDev);
  expect(layer.progress).toMatchObject({
    processed: 3,
    failed: 2,
    loaded: 1,
    anchor: "unique.ifc",
  });
  expect(layer.progress.diagnostics).toHaveLength(2);
  expect(fakes.convert).toHaveBeenCalledTimes(1);
  expect(mounted).toHaveBeenCalledOnce();
  expect(allowDev).toHaveBeenCalledOnce();
  await layer.dispose();
});

it("keeps a slow conversion eligible after sustained foreground time and only skips on request", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const activity = new WorkActivity(),
    converting = deferred<AbortSignal>();
  const late = deferred<Uint8Array>();
  fakes.convert.mockImplementationOnce((_bytes, signal) => {
    converting.resolve(signal);
    return late.promise;
  });
  const mounted = vi.fn(),
    layer = site(activity, mounted);
  const all = layer.start(() => {}),
    signal = await converting.promise;
  activity.setPaused(true);
  await vi.advanceTimersByTimeAsync(240_000);
  expect(signal.aborted).toBe(false);
  activity.setPaused(false);
  await vi.advanceTimersByTimeAsync(240_000);
  expect(signal.aborted).toBe(false);
  expect(layer.progress.processed).toBe(0);
  layer.skipCurrent();
  await all;
  late.resolve(new Uint8Array([1]));
  await layer.dispose();
  expect(signal.aborted).toBe(true);
  expect(layer.progress).toMatchObject({
    anchor: "b.ifc",
    loaded: 1,
    deferred: 1,
    processed: 2,
    failed: 0,
  });
  expect(mounted).toHaveBeenCalledTimes(1);
  expect(fakes.load).toHaveBeenCalledTimes(1);
  expect(fakes.save).toHaveBeenCalledTimes(1);
});

it("skips a pending model coordinate request and discards its late frame", async () => {
  const activity = new WorkActivity(),
    entered = deferred<void>(),
    late = deferred<number[]>();
  fakes.load.mockResolvedValueOnce({
    ...model(),
    getCoordinates: () => {
      entered.resolve();
      return late.promise;
    },
  });
  const mounted = vi.fn(),
    layer = site(activity, mounted);
  const all = layer.start(() => {});
  await entered.promise;
  layer.skipCurrent();
  await all;
  late.resolve([9, 1, 1, 1, 0, 0, 0, 1, 0]);
  await layer.dispose();
  expect(fakes.abort).toHaveBeenCalledTimes(1);
  expect(fakes.disposeModel).toHaveBeenCalledTimes(1);
  expect(mounted).toHaveBeenCalledTimes(1);
  expect(layer.progress).toMatchObject({ anchor: "b.ifc", deferred: 1 });
});

it("cleans only the skipped model when its load result arrives after a sibling is visible", async () => {
  const loading = deferred<void>(),
    old = deferred<ReturnType<typeof model>>(),
    cleaned = deferred<void>();
  fakes.load.mockImplementationOnce(() => {
    loading.resolve();
    return old.promise;
  });
  fakes.disposeModel.mockImplementationOnce(() => {
    cleaned.resolve();
  });
  const mounted = vi.fn(),
    layer = site(new WorkActivity(), mounted);
  const done = layer.start(() => {});
  await loading.promise;
  layer.skipCurrent();
  await done;
  const skippedId = fakes.load.mock.calls[0][1].modelId as string;
  const visibleId = fakes.load.mock.calls[1][1].modelId as string;
  expect(visibleId).not.toEqual(skippedId);
  old.resolve(model());
  await cleaned.promise;
  expect(fakes.disposeModel.mock.calls).toEqual([[skippedId]]);
  expect(layer.bounds().isEmpty()).toBe(false);
  expect(layer.progress.anchor).toEqual("b.ifc");
  expect(mounted).toHaveBeenCalledOnce();
  await layer.dispose();
});

it("settles with no anchor when all IFC sources fail and stops queued work when the project closes", async () => {
  const mounted = vi.fn();
  fakes.convert.mockRejectedValue(new Error("bad source"));
  const failed = site(new WorkActivity(), mounted);
  const allowDev = vi.fn();
  await failed.start(allowDev);
  expect(allowDev).toHaveBeenCalledOnce();
  expect(failed.progress).toMatchObject({ failed: 2, processed: 2, loaded: 0 });
  expect(failed.progress.anchor).toBeUndefined();
  await failed.dispose();
  const converting = deferred<AbortSignal>();
  fakes.convert.mockImplementation((_bytes, signal) => {
    converting.resolve(signal);
    return new Promise(() => {});
  });
  const closed = site(new WorkActivity(), mounted);
  const closedDev = vi.fn();
  const all = closed.start(closedDev),
    signal = await converting.promise;
  await closed.dispose();
  await all;
  expect(signal.aborted).toBe(true);
  expect(closed.progress.processed).toBe(0);
  expect(closedDev).not.toHaveBeenCalled();
  expect(mounted).not.toHaveBeenCalled();
});

it("terminates a silent conversion Worker when its source is cancelled", async () => {
  const terminate = vi.fn(),
    postMessage = vi.fn();
  vi.stubGlobal("document", { baseURI: "https://app.localhost/" });
  vi.stubGlobal(
    "Worker",
    class {
      terminate = terminate;
      postMessage = postMessage;
    },
  );
  const { runIfcWorker } =
    await vi.importActual<typeof import("../ifcWorkerPort")>(
      "../ifcWorkerPort",
    );
  const controller = new AbortController(),
    bytes = new ArrayBuffer(8);
  const result = runIfcWorker("worker.js", bytes, controller.signal);
  expect(postMessage).toHaveBeenCalledOnce();
  controller.abort();
  await expect(result).rejects.toMatchObject({ name: "AbortError" });
  expect(terminate).toHaveBeenCalledOnce();
});
