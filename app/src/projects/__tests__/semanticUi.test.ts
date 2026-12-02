import { afterEach, describe, expect, it, vi } from "vitest";
import { readLayout, saveLayout } from "../semanticLayout";
import { visibleRows } from "../semanticTree";
import type { Row } from "../semantic/modelTypes";

function row(key: string, title: string, hasChildren = false): Row {
  return { key, title, hasChildren };
}

describe("semantic workspace navigation state", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("reveals repeated names independently by key and only expands visible branches", () => {
    const root = row("a", "设备", true),
      a = row("a/1", "套管"),
      b = row("a/2", "套管", true),
      leaf = row("a/2/0", "端子");
    const children = new Map([
      [root.key, [a, b]],
      [b.key, [leaf]],
    ]);
    expect(
      visibleRows([root], new Set([b.key]), children).map((r) => r.row.key),
    ).toEqual(["a"]);
    expect(
      visibleRows([root], new Set([root.key, b.key]), children).map((r) => [
        r.row.key,
        r.depth,
      ]),
    ).toEqual([
      ["a", 0],
      ["a/1", 1],
      ["a/2", 1],
      ["a/2/0", 2],
    ]);
  });
  it("restores the same project selection, expanded paths and tab independently of viewport", () => {
    const data = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => data.get(k),
      setItem: (k: string, v: string) => data.set(k, v),
    });
    const settings = readLayout("first", true);
    settings.selected = { view: "assembly", key: "dev/1", title: "相 A" };
    settings.tab = "来源";
    settings.expansions.assembly = ["dev"];
    settings.inspector = true;
    saveLayout("first", settings);
    expect(readLayout("first", true)).toEqual(settings);
    expect(readLayout("second", true).selected).toBeUndefined();
    expect(readLayout("first", false).selected).toBeUndefined();
  });
  it("uses an empty view preference on invalid storage", () => {
    vi.stubGlobal("localStorage", { getItem: () => "{broken" });
    expect(readLayout("p", false)).toMatchObject({
      tree: false,
      view: "inventory",
      tab: "概览",
    });
  });
});
