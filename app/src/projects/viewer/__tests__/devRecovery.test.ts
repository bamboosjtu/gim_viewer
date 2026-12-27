import { beforeEach, expect, it, vi } from "vitest";
import { Matrix4, PerspectiveCamera, Raycaster, Vector3 } from "three";
import { DevLayer } from "../devLayer";
import { MobileLodView } from "../devLod";
import { WorkActivity } from "../workActivity";
import { ModelMemoryError } from "../../modelMemory";
import type { DevTemplate } from "../../geometry/devTemplate";

const mocks = vi.hoisted(() => ({ compile: vi.fn(), memory: vi.fn() }));
vi.mock("../../geometry/devWorker", () => ({
  DevWorker: class {
    compile = mocks.compile;
    trimCache() {}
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

it("prepares one DEV before the anchor and draws all L0 roots in its frame without semantic bindings", async () => {
  mocks.memory.mockResolvedValue(64 * 1024 * 1024);
  mocks.compile.mockImplementation(async (path: string) => ({
    template: { ...template(), path },
    cached: false,
  }));
  const activity = new WorkActivity();
  const dev = layer(activity, ["root.dev", "tail.dev"]);
  dev.start(true);
  await vi.waitFor(() => expect(mocks.compile).toHaveBeenCalledOnce());
  expect(dev.object.children).toHaveLength(0);
  expect(dev.progress.processed).toBe(0);
  await activity.run(async () => {
    dev.setAnchor(new Matrix4().makeTranslation(7, 0, 0));
    dev.allowPlacement();
  });
  await vi.waitFor(() => expect(dev.progress.visible).toBe(2));
  expect(dev.bounds().min.x).toBe(7);
  expect(mocks.compile).toHaveBeenCalledTimes(2);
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

it("keeps one base job in flight under pressure and admits a sibling when memory recovers", async () => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  mocks.memory.mockResolvedValue(64 * 1024 * 1024);
  mocks.compile.mockImplementation(async (path: string) => {
    if (path === "root.dev") await pending;
    return { template: { ...template(), path }, cached: false };
  });
  const dev = layer(new WorkActivity(), ["root.dev", "small.dev"]);
  dev.setMemoryPressure(true);
  dev.start();
  await vi.waitFor(() => expect(mocks.compile).toHaveBeenCalledOnce());
  expect(dev.progress.visible).toBe(0);
  dev.setMemoryPressure(false);
  await vi.waitFor(() => expect(dev.progress.visible).toBe(1));
  finish();
  await vi.waitFor(() => expect(dev.progress.visible).toBe(2));
  dev.dispose();
});

it("admits two roots and publishes a completed small root while the first compiler is still working", async () => {
  let finish!: (result: { template: DevTemplate; cached: boolean }) => void;
  mocks.memory.mockResolvedValue(64 * 1024 * 1024);
  mocks.compile
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockImplementation(async (path: string) => ({
      template: { ...template(), path },
      cached: false,
    }));
  const dev = layer(new WorkActivity(), ["root.dev", "small.dev", "tail.dev"]);
  dev.start();
  await vi.waitFor(() =>
    expect(dev.progress).toMatchObject({
      processed: 2,
      visible: 2,
    }),
  );
  expect(dev.progress.current?.path).toBe("root.dev");
  expect(mocks.compile.mock.calls.map(([path]) => path)).toEqual([
    "root.dev",
    "small.dev",
    "tail.dev",
  ]);
  finish({ template: template(), cached: false });
  await vi.waitFor(() =>
    expect(dev.progress).toMatchObject({
      processed: 3,
      visible: 3,
      templates: 3,
    }),
  );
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

it.each([1, 2] as const)(
  "keeps both base parts until L%s recovers from a read failure and memory pressure",
  async (lod) => {
    const full = template();
    full.parts.push({
      meshKey: "body",
      assemblyPath: "solid:1",
      matrix: new Matrix4().makeTranslation(4, 0, 0).toArray(),
    });
    const partial = { ...template(), lod };
    mocks.memory.mockResolvedValue(64 * 1024 * 1024);
    mocks.compile
      .mockResolvedValueOnce({ template: full, cached: true })
      .mockResolvedValueOnce({
        template: {
          ...partial,
          missing: 1,
          retryable: true,
          diagnostics: ["b.mod · read failed"],
        },
        cached: false,
      })
      .mockResolvedValueOnce({
        template: {
          ...partial,
          memoryDeferred: true,
          retryable: true,
          diagnostics: ["memory deferred"],
        },
        cached: false,
      })
      .mockResolvedValueOnce({ template: { ...full, lod }, cached: false });
    const dev = layer();
    const camera = new PerspectiveCamera(60, 1, 0.00001, 1);
    camera.position.y = 0.004;
    camera.lookAt(0, 0, 0);
    const near = new MobileLodView(camera, 400, 400);
    const request = () =>
      lod === 1 ? dev.camera(near) : dev.requestFine(new Set(["root.dev"]));
    const attachment = new Raycaster(
      new Vector3(0.0042, 0.01, -0.0002),
      new Vector3(0, -1, 0),
    );
    dev.start();
    await vi.waitFor(() => expect(dev.progress.visible).toBe(1));
    const base = dev.object.children[0];
    for (const [i, diagnostic] of [
      "b.mod · read failed",
      "memory deferred",
    ].entries()) {
      request();
      await vi.waitFor(() =>
        expect(dev.progress.diagnostics).toContain(diagnostic),
      );
      expect(mocks.compile).toHaveBeenCalledTimes(i + 2);
      expect(dev.progress.detailed).toBe(0);
      expect(dev.object.children).toEqual([base]);
      dev.object.updateMatrixWorld(true);
      expect(dev.pick(attachment)?.identity.assembly).toBe("solid:1");
      dev.setMemoryPressure(true);
      dev.setMemoryPressure(false);
    }
    await vi.waitFor(() => expect(dev.progress.detailed).toBe(1));
    expect(mocks.compile).toHaveBeenCalledTimes(4);
    expect(dev.progress[lod === 1 ? "lod1" : "lod2"]).toBe(1);
    expect(dev.object.children).toHaveLength(2);
    dev.object.updateMatrixWorld(true);
    expect(dev.pick(attachment)?.identity.assembly).toBe("solid:1");
    dev.dispose();
  },
);

it.each([35, 25])(
  "rechecks the latest camera while L1 is in flight at %i CSS pixels",
  async (pixels) => {
    mocks.memory.mockResolvedValue(64 * 1024 * 1024);
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    mocks.compile
      .mockResolvedValueOnce({ template: template(), cached: false })
      .mockImplementationOnce(async () => {
        await pending;
        return { template: { ...template(), lod: 1 }, cached: false };
      });
    const dev = layer();
    dev.start();
    await vi.waitFor(() => expect(dev.progress.visible).toBe(1));
    const base = dev.object.children[0];
    const view = (size: number) => {
      // The fixture spans 2 mm at the origin in a 400 CSS pixel viewport.
      const camera = new PerspectiveCamera(60, 1, 0.00001, 2);
      camera.position.y = (0.002 * 200 * Math.sqrt(3)) / size;
      camera.lookAt(0, 0, 0);
      return new MobileLodView(camera, 400, 400);
    };
    dev.camera(view(35));
    expect(mocks.compile).toHaveBeenCalledOnce();
    dev.camera(view(45));
    await vi.waitFor(() => expect(mocks.compile).toHaveBeenCalledTimes(2));
    dev.camera(view(pixels));
    expect(dev.object.children).toEqual([base]);
    finish();
    await vi.waitFor(() => expect(dev.progress.current).toBeUndefined());
    // Crossing 40 px matters even if the last pose is in the 30–40 band.
    const retained = pixels === 35 ? 1 : 0;
    expect(dev.progress.lod1).toBe(retained);
    expect(dev.object.children).toHaveLength(1 + retained);
    expect(dev.progress.visible).toBe(1);
    expect(mocks.compile).toHaveBeenCalledTimes(2);
    dev.dispose();
  },
);
