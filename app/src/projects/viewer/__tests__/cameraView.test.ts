import { afterEach, expect, it, vi } from "vitest";
import { readCameraView, writeCameraView } from "../cameraView";
import { WorkActivity } from "../workActivity";

afterEach(() => { vi.unstubAllGlobals(); });

it("recovers a finite camera only for the saved source and coordinate frame", () => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => values.get(k),
    setItem: (k: string, v: string) => values.set(k, v),
  });
  const view = {
    position: [1, 2, 3],
    target: [3, 1, 2],
    near: 0.01,
    far: 20000,
  };
  writeCameraView("station", "anchor", view);
  expect(readCameraView("station", "anchor")).toEqual(view);
  expect(readCameraView("station", "local")).toBeUndefined();
  writeCameraView("station", "anchor", { ...view, far: NaN });
  expect(readCameraView("station", "anchor")).toBeUndefined();
});

it("defers work until a hidden workspace returns or releases its gate", async () => {
  const control = new WorkActivity();
  control.setPaused(true);
  const held = control.wait();
  control.setPaused(true);
  expect(control.wait()).toBe(held);
  let resumed = false;
  const open = held!.then(() => {
    resumed = true;
  });
  await Promise.resolve();
  expect(resumed).toBe(false);
  control.setPaused(false);
  await open;
  expect(control.wait()).toBeUndefined();
});
