import { beforeEach, expect, it, vi } from "vitest";
import { Matrix4 } from "three";
import { DevLayer } from "../devLayer";
import { WorkActivity } from "../workActivity";
import { ModelMemoryError } from "../../modelMemory";
import type { DevTemplate } from "../../geometry/devTemplate";

const mocks = vi.hoisted(() => ({ compile: vi.fn(), memory: vi.fn() }));
vi.mock("../../geometry/devWorker", () => ({
  DevWorker: class {
    compile = mocks.compile;
    dispose() {}
  },
}));
vi.mock("../../../native/projectSource", () => ({
  systemMemoryBytes: mocks.memory,
}));

const matrix = new Matrix4().toArray();
function template(memoryDeferred = false): DevTemplate {
  return {
    path: "root.dev",
    lod: 0,
    parts: [
      {
        meshKey: "body",
        assemblyPath: "solid:0",
        matrix,
        approximated: memoryDeferred,
      },
    ],
    meshes: new Map([
      [
        "body",
        {
          positions: new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0]),
          normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        },
      ],
    ]),
    diagnostics: [],
    bytes: 72,
    visited: 1,
    missing: 0,
    memoryDeferred,
    retryable: memoryDeferred,
  };
}
function layer(activity = new WorkActivity(), paths = ["root.dev"]) {
  return new DevLayer(
    paths.map((devPath) => ({
      id: devPath,
      sourceId: devPath,
      sourceContextId: devPath,
      name: devPath,
      devPath,
      placementMatrix: matrix,
    })),
    [],
    { id: "p", generation: 1, sourceSha256: "sha" },
    activity,
    () => {},
    2048,
  );
}
beforeEach(() => {
  vi.resetAllMocks();
});

it("prepares one DEV before the anchor and waits for semantics before compiling the tail", async () => {
  mocks.memory.mockResolvedValue(64 * 1024 * 1024);
  mocks.compile.mockImplementation(async (path: string) => ({
    template: { ...template(), path },
    cached: false,
  }));
  const activity = new WorkActivity();
  const dev = layer(activity, ["root.dev", "tail.dev"]);
  dev.start(true, true);
  await vi.waitFor(() => expect(mocks.compile).toHaveBeenCalledOnce());
  expect(dev.object.children).toHaveLength(0);
  expect(dev.progress.processed).toBe(0);
  await activity.run(async () => {
    dev.setAnchor(new Matrix4().makeTranslation(7, 0, 0));
    dev.allowPlacement();
  });
  await vi.waitFor(() => expect(dev.progress.visible).toBe(1));
  expect(dev.bounds().min.x).toBe(7);
  expect(mocks.compile).toHaveBeenCalledOnce();
  dev.continueLoading();
  await vi.waitFor(() => expect(dev.progress.visible).toBe(2));
  dev.dispose();
});
it("reopens a rejected draw only when memory recovers and settles the same root once", async () => {
  mocks.memory.mockResolvedValue(100);
  mocks.compile.mockResolvedValue({ template: template(), cached: true });
  const dev = layer();
  dev.start();
  await vi.waitFor(() =>
    expect(dev.progress).toMatchObject({
      processed: 1,
      deferred: 1,
      visible: 0,
    }),
  );
  dev.retryDeferred(100);
  expect(mocks.compile).toHaveBeenCalledTimes(1);
  mocks.memory.mockResolvedValue(64 * 1024 * 1024);
  dev.retryDeferred(64 * 1024 * 1024);
  dev.retryDeferred(64 * 1024 * 1024);
  await vi.waitFor(() =>
    expect(dev.progress).toMatchObject({
      expected: 1,
      processed: 1,
      templates: 1,
      cached: 1,
      deferred: 0,
      visible: 1,
    }),
  );
  expect(mocks.compile).toHaveBeenCalledTimes(2);
  dev.dispose();
});

it("keeps a partial representation while another attempt lacks memory, then replaces it", async () => {
  mocks.memory.mockResolvedValue(64 * 1024 * 1024);
  mocks.compile
    .mockResolvedValueOnce({ template: template(true), cached: false })
    .mockRejectedValueOnce(new ModelMemoryError("读取"))
    .mockResolvedValueOnce({ template: template(), cached: false });
  const dev = layer();
  dev.start();
  await vi.waitFor(() =>
    expect(dev.progress).toMatchObject({
      processed: 1,
      deferred: 1,
      visible: 1,
      approximated: 1,
      incomplete: 0,
    }),
  );
  const partial = dev.object.children[0];
  dev.retryDeferred();
  await vi.waitFor(() => expect(mocks.compile).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(dev.progress.current).toBeUndefined());
  expect(dev.object.children[0]).toBe(partial);
  expect(dev.progress).toMatchObject({
    deferred: 1,
    incomplete: 0,
    visible: 1,
  });
  dev.retryDeferred();
  await vi.waitFor(() =>
    expect(dev.progress).toMatchObject({
      processed: 1,
      deferred: 0,
      approximated: 0,
      visible: 1,
    }),
  );
  expect(dev.object.children).toHaveLength(1);
  expect(dev.object.children[0]).not.toBe(partial);
  dev.dispose();
});

it("retains usable partial geometry when a retry encounters a transient source failure", async () => {
  mocks.memory.mockResolvedValue(64 * 1024 * 1024);
  mocks.compile
    .mockResolvedValueOnce({ template: template(true), cached: false })
    .mockResolvedValueOnce({
      template: { ...template(), missing: 1, retryable: true },
      cached: false,
    });
  const dev = layer();
  dev.start();
  await vi.waitFor(() =>
    expect(dev.progress).toMatchObject({ deferred: 1, visible: 1 }),
  );
  const partial = dev.object.children[0];
  dev.retryDeferred();
  await vi.waitFor(() =>
    expect(dev.progress).toMatchObject({
      processed: 1,
      deferred: 0,
      incomplete: 1,
      visible: 1,
    }),
  );
  expect(dev.object.children[0]).toBe(partial);
  dev.dispose();
});
