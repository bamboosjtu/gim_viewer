import { afterEach, expect, it, vi } from "vitest";
import { MapWorkspace } from "../workspace";
import { getSettings } from "../../native/bridge";

const maps = vi.hoisted(
  () =>
    [] as {
      style: { sources: Record<string, { tiles: string[]; maxzoom?: number }> };
      handlers: Record<string, (e?: unknown) => void>;
    }[],
);
vi.mock("maplibre-gl", () => ({
  default: {
    Map: class {
      handlers = {};
      constructor({ style }: { style: (typeof maps)[number]["style"] }) {
        maps.push({ style, handlers: this.handlers });
      }
      on(type: string, handler: () => void) {
        Object.assign(this.handlers, { [type]: handler });
      }
      getCenter() {
        return { toArray: () => [0, 0] };
      }
      getZoom() {
        return 9;
      }
      isStyleLoaded() {
        return true;
      }
      getSource() {
        return { setData: vi.fn() };
      }
      remove() {}
    },
  },
}));
afterEach(() => {
  maps.length = 0;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
function view() {
  vi.useFakeTimers();
  const canvas = {
    hidden: false,
    addEventListener: vi.fn(),
    setAttribute: vi.fn(),
  };
  vi.stubGlobal("window", {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal("navigator", { userAgent: "Chrome/145" });
  vi.stubGlobal("localStorage", { getItem: () => null });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("document", {
    createElement: (type: string) => (type === "canvas" ? canvas : {}),
    getElementById: () => null,
  });
  const host = { append: vi.fn(), clientWidth: 0 } as unknown as HTMLElement;
  const status = vi.fn();
  return {
    canvas,
    status,
    map: new MapWorkspace(host, vi.fn(), status, vi.fn()),
  };
}
const tile = {
  sourceId: "tiles",
  dataType: "source",
  tile: { state: "loaded" },
};
it.each([true, false])(
  "waits for the engineering overlay and real OSM imagery in either order (%s)",
  async (tileFirst) => {
    const { map, canvas } = view();
    const settings = await getSettings();
    expect(settings).toEqual({ baseLayer: "osm", tiandituKey: "" });
    await map.setBase(settings);
    const { style, handlers: h } = maps[0];
    expect(style.sources.tiles).toMatchObject({
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      maxzoom: 19,
    });
    h.sourcedata({
      sourceId: "tiles",
      dataType: "source",
      isSourceLoaded: true,
    });
    if (tileFirst) h.sourcedata(tile);
    else h.load();
    expect(canvas.hidden).toBe(false);
    if (tileFirst) h.load();
    else h.sourcedata(tile);
    expect(canvas.hidden).toBe(true);
    map.destroy();
  },
);
it("falls back without a key, ignores stale events and keeps the engineering canvas on timeout", async () => {
  const { map, canvas, status } = view();
  await map.setBase({ baseLayer: "imagery", tiandituKey: "" });
  expect(Object.keys(maps[0].style.sources)).toEqual(["tiles"]);
  await map.setBase({ baseLayer: "vector", tiandituKey: "demo" });
  expect(maps[1].style.sources.tiles0.tiles[0]).toContain(
    "tianditu.gov.cn/vec_w/",
  );
  maps[0].handlers.load();
  maps[0].handlers.sourcedata(tile);
  expect(canvas.hidden).toBe(false);
  await vi.advanceTimersByTimeAsync(10000);
  await vi.dynamicImportSettled();
  expect(maps[2].style.sources.tiles).toBeDefined();
  await vi.advanceTimersByTimeAsync(10000);
  expect(status).toHaveBeenLastCalledWith(
    "底图不可用 · 无底图工程图",
    "canvas",
  );
  expect(canvas.hidden).toBe(false);
  map.destroy();
});
it("counts consecutive failures only and ignores aborted tile requests", async () => {
  const { map, canvas } = view();
  await map.setBase(await getSettings());
  const { handlers: h } = maps[0];
  h.load();
  for (let i = 0; i < 5; i++) {
    h.error({ error: new Error("aborted") });
    h.error({ error: new Error("404") });
    h.sourcedata(tile);
  }
  expect(canvas.hidden).toBe(true);
  for (let i = 0; i < 4; i++) h.error({ error: new Error("404") });
  expect(canvas.hidden).toBe(false);
  map.destroy();
});
