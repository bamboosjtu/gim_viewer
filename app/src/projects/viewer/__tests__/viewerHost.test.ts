import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Box3, Vector3 } from "three";
import { ViewerHost } from "../viewerHost";

const render = vi.hoisted(() => vi.fn());
vi.mock("three", async (load) => ({
  ...(await load<typeof import("three")>()),
  WebGLRenderer: class {
    info = {
      memory: { geometries: 1, textures: 0 },
      render: { calls: 1, triangles: 1 },
    };
    setPixelRatio() {}
    private readonly gl = {
      isContextLost: vi.fn(() => false),
      getError: vi.fn(() => 0),
      OUT_OF_MEMORY: 1285,
    };
    getContext() {
      return this.gl;
    }
    getSize(size: { set(x: number, y: number): unknown }) {
      return size.set(360, 640);
    }
    render = render;
    dispose() {}
    forceContextLoss() {}
  },
}));
vi.mock("three/examples/jsm/controls/OrbitControls.js", async () => {
  const { Vector3 } = await vi.importActual<typeof import("three")>("three");
  return {
    OrbitControls: class {
      target = new Vector3();
      addEventListener() {}
      update() {}
      dispose() {}
    },
  };
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  render.mockReset();
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  vi.stubGlobal("devicePixelRatio", 1);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("requestAnimationFrame", (fn: () => void) =>
    setTimeout(fn, 16),
  );
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
});

function createHost() {
  return new ViewerHost(
    { clientWidth: 360, clientHeight: 640 } as HTMLCanvasElement,
    () => {},
  );
}

it("coalesces expensive background frames, wakes when their delay expires and draws interaction immediately", () => {
  render.mockImplementation(() => {
    // A software-rendered frame can spend hundreds of milliseconds in submission.
    vi.advanceTimersByTime(200);
  });
  const host = createHost();
  host.invalidateScene();
  vi.advanceTimersByTime(16);
  expect(render).toHaveBeenCalledTimes(1);
  for (let i = 0; i < 30; i++) host.invalidateScene();
  vi.advanceTimersByTime(599);
  expect(render).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(17);
  expect(render).toHaveBeenCalledTimes(2);
  host.invalidateScene();
  host.invalidate();
  vi.advanceTimersByTime(16);
  expect(render).toHaveBeenCalledTimes(3);
  host.invalidateScene();
  host.setPaused(true);
  vi.advanceTimersByTime(1000);
  expect(render).toHaveBeenCalledTimes(3);
  host.setPaused(false);
  vi.advanceTimersByTime(16);
  expect(render).toHaveBeenCalledTimes(4);
  host.dispose();
  vi.advanceTimersByTime(1000);
  expect(render).toHaveBeenCalledTimes(4);
});

it("keeps other models within the far plane when locating a small object", () => {
  const host = createHost();
  const target = new Box3(new Vector3(-1, -1, -1), new Vector3(1, 1, 1));
  const project = new Box3(
    new Vector3(-120, -8, -280),
    new Vector3(120, 15, 8),
  );
  host.camera.position.set(0, 0, 16);
  host.fit(target, project);
  expect(host.controls.target.toArray()).toEqual([0, 0, 0]);
  expect(host.camera.position.z).toBeLessThan(10);
  expect(host.camera.far).toBeGreaterThan(
    host.camera.position.z - project.min.z,
  );
  host.dispose();
});

it("preserves a saved orbit when new geometry extends the scene and restores an above-ground overview on demand", () => {
  const host = createHost();
  const first = new Box3(new Vector3(-4, -1, -4), new Vector3(4, 6, 4));
  const project = first.clone().expandByPoint(new Vector3(140, -12, -240));
  const saved = {
    position: [10, -20, 20],
    target: [0, 0, 0],
    near: 0.02,
    far: 75,
  };
  host.restoreView(saved, first);
  expect(host.cameraView()).toMatchObject({
    position: saved.position,
    target: saved.target,
    near: saved.near,
  });
  expect(host.extendSceneDepth(project)).toBe(true);
  expect(host.cameraView().position).toEqual(saved.position);
  expect(host.camera.far).toBeGreaterThan(
    host.camera.position.distanceTo(new Vector3(140, -12, -240)),
  );
  expect(host.extendSceneDepth(first)).toBe(false);
  host.fitOverview(project);
  expect(host.controls.target.toArray()).toEqual(
    project.getCenter(new Vector3()).toArray(),
  );
  expect(host.camera.position.y).toBeGreaterThan(host.controls.target.y);
  host.dispose();
});

it.each(["geometry", "texture", "release", "lost"])(
  "checks a %s transition before announcing the frame and stops on GPU failure",
  (kind) => {
    const first = vi.fn(),
      rendered = vi.fn(),
      unavailable = vi.fn();
    const host = new ViewerHost(
      { clientWidth: 360, clientHeight: 640 } as HTMLCanvasElement,
      first,
      rendered,
      unavailable,
    );
    const gl = host.renderer.getContext();
    const memory = host.renderer.info.memory;
    const step = () => {
      host.invalidate();
      vi.advanceTimersByTime(16);
    };
    if (kind === "release") {
      step();
      step();
      expect(rendered).toHaveBeenCalledTimes(2);
      expect(gl.getError).toHaveBeenCalledOnce();
      memory.geometries = 0;
    } else if (kind === "lost") {
      vi.mocked(gl.isContextLost).mockReturnValue(true);
    } else {
      memory.geometries = 0;
      render.mockImplementationOnce(() => {
        if (kind === "geometry") memory.geometries++;
        else memory.textures++;
      });
    }
    vi.mocked(gl.getError).mockReturnValue(gl.OUT_OF_MEMORY);
    step();
    expect(unavailable).toHaveBeenCalledOnce();
    expect(gl.getError).toHaveBeenCalledTimes(
      kind === "lost" ? 0 : kind === "release" ? 2 : 1,
    );
    expect(first).toHaveBeenCalledTimes(kind === "release" ? 1 : 0);
    expect(rendered).toHaveBeenCalledTimes(kind === "release" ? 2 : 0);
    host.dispose();
  },
);
