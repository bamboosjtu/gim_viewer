import { expect, it } from "vitest";
import { devCoverageRows } from "../devCoverage";
import type { DevProgress } from "../devLayer";

it("reports base-LOD root coverage without counting detail upgrades or adding overlapping counts", () => {
  const progress: DevProgress = {
    expected: 5, processed: 4, visible: 2, approximated: 2, incomplete: 1,
    empty: 1, deferred: 1, cached: 0, templates: 2, detailed: 0, diagnostics: [],
  };
  const counts = () => Object.fromEntries(devCoverageRows(progress));
  expect(counts()).toEqual({"工程中的 DEV 根":5, "已处理":4, "已显示":2, "含近似表示":2, "有来源缺口":1, "无可绘几何":1, "容量暂缓":1});
  progress.detailed = 2;
  expect(counts()["已显示"]).toBe(2);
  expect(counts()["含近似表示"]).toBe(2);
});
