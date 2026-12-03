import { afterEach, expect, it, vi } from "vitest";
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
    getContext() {
      return {
        isContextLost: () => false,
        getError: () => 0,
        OUT_OF_MEMORY: 1285,
      };
    }
    getSize(size: { set(x: number, y: number): unknown }) {
      return size.set(360, 640);
    }
    render = render;
    dispose() {}
    forceContextLoss() {}
  },
}));
vi.mock("three/examples/jsm/controls/OrbitControls.js", () => ({
  OrbitControls: class {
    addEventListener() {}
    dispose() {}
  },
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  render.mockReset();
});

it("coalesces expensive background frames, wakes when their delay expires and draws interaction immediately", () => {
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
  render.mockImplementation(() => {
    // A software-rendered frame can spend hundreds of milliseconds in submission.
    vi.advanceTimersByTime(200);
  });
  const host = new ViewerHost(
    { clientWidth: 360, clientHeight: 640 } as HTMLCanvasElement,
    () => {},
  );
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
