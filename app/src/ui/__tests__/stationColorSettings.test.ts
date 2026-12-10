import { afterEach, expect, it, vi } from "vitest";
import { savedStationColorMode } from "@gim/gim-primitives/geometry/stationPalette.js";
import {
  MobileMapToolsController,
  type MobileMapToolsHost,
} from "../mobileMapToolsController";
vi.mock("../../native/bridge", () => ({
  saveSettings: vi.fn().mockResolvedValue(undefined),
}));
afterEach(() => {
  vi.unstubAllGlobals();
});
it("saves the station palette without opening a line map", async () => {
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => stored.get(k),
    setItem: (k: string, v: string) => stored.set(k, v),
  });
  const controls: Record<string, { value: string }> = {
    "base-layer": { value: "osm" },
    "tdt-key": { value: "" },
    "station-color-mode": { value: "" },
  };
  const handlers = new Map<string, () => void>();
  let task: Promise<unknown> | undefined;
  const host = {
    getSettings: () => ({ baseLayer: "osm" as const, tiandituKey: "" }),
    el: (id: string) => controls[id] as HTMLSelectElement,
    bind: (id: string, f: () => void) => handlers.set(id, f),
    modal: vi.fn(),
    map: vi.fn(),
    closeModal: vi.fn(),
    setSettings: vi.fn(),
    notify: vi.fn(),
    runUiTask: (p: Promise<unknown>) => {
      task = p;
    },
    project: () => undefined,
    timings: () => [],
    selectedObject: () => undefined,
  };
  new MobileMapToolsController(host as MobileMapToolsHost).showSettings();
  expect(controls["station-color-mode"].value).toBe("standard");
  controls["station-color-mode"].value = "original";
  handlers.get("settings-save")!();
  await task;
  expect(savedStationColorMode()).toBe("original");
  expect(host.map).not.toHaveBeenCalled();
});
