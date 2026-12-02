import type { DevProgress } from "./devLayer";

export function devCoverageRows(progress: DevProgress) {
  return [
    ["工程中的 DEV 根", progress.expected],
    ["已处理", progress.processed],
    ["已显示", progress.visible],
    ["含近似表示", progress.approximated],
    ["有来源缺口", progress.incomplete],
    ["无可绘几何", progress.empty],
    ["容量暂缓", progress.deferred],
  ] as const;
}

export function createDevCoverage(progress: DevProgress) {
  const element = document.createElement("details");
  element.className = "geom-coverage";
  const summary = document.createElement("summary");
  summary.textContent = "DEV 几何覆盖";
  const note = document.createElement("p");
  note.textContent =
    "按基础模型的 DEV 根计数。已加入场景的根计为「已显示」，其中可能含近似表示，也可能有来源缺口。";
  const list = document.createElement("dl");
  const values = devCoverageRows(progress).map(([label]) => {
    const row = document.createElement("div");
    const term = document.createElement("dt");
    term.textContent = label;
    const value = document.createElement("dd");
    row.append(term, value);
    list.append(row);
    return value;
  });
  element.append(summary, note, list);
  const update = () => {
    if (!element.open) return;
    devCoverageRows(progress).forEach(([, number], i) => {
      const value = values[i];
      const count = String(number);
      if (value.textContent !== count) value.textContent = count;
    });
  };
  element.addEventListener("toggle", update);
  return { element, update };
}
