import { describe, it, expect } from "vitest";
import {
  bundleScale,
  localFrame,
  fitGround,
  validLocation,
} from "../spatial.js";
describe("line display frame", () => {
  it("keeps altitude differences in metres", () => {
    const frame = localFrame([0, 0, 102]);
    expect(frame([0, 0, -3])).toEqual([0, 0, -105]);
    expect(frame([0.01, 0, 102])[0]).toBeCloseTo(1113.195, 2);
    expect(validLocation([0, 0, NaN])).toBe(false);
  });
  it("requires unique spacing evidence", () => {
    expect(
      bundleScale(
        [
          [0, 0, 1],
          [0.5, 0, 1],
        ],
        500,
      ),
    ).toBe(1);
    expect(
      bundleScale(
        [
          [0, 0, 1],
          [500, 0, 1],
        ],
        500,
      ),
    ).toBe(0.001);
    expect(
      bundleScale(
        [
          [0, 0, 1],
          [500, 0, 1],
        ],
        450,
      ),
    ).toBeUndefined();
    expect(bundleScale([[0, 0, 1]], 500)).toBeUndefined();
  });
  it("retains distinct ground controls at every footing", () => {
    const rows = [
      { x: -2, y: 3, z: -1, radius: 0.2 },
      { x: 2, y: 3, z: 5, radius: 0.2 },
    ];
    expect(fitGround(-2, 3, rows)).toBe(-1);
    expect(fitGround(2, 3, rows)).toBe(5);
    expect(fitGround(0, 3, rows)).toBeCloseTo(2);
    expect(fitGround(0, 0, [])).toBeUndefined();
  });
});
