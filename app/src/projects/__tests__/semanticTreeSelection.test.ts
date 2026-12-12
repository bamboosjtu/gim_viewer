import { afterEach, expect, it, vi } from "vitest";
import { SemanticTree } from "../semanticTree";

class ElementStub {
  style = {};
  dataset: Record<string, string> = {};
  children: ElementStub[] = [];
  scrollTop = 0;
  clientHeight = 480;
  append(...nodes: ElementStub[]) {
    this.children.push(...nodes);
  }
  set textContent(_value: string) {
    this.children = [];
  }
  setAttribute() {}
  onclick?: () => void;
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it("keeps the selected search hit when a previous model reveal returns late", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("document", { createElement: () => new ElementStub() });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const list = new ElementStub();
  const selected = vi.fn();
  let latest: Promise<void> | undefined;
  const tree = new SemanticTree(
    list as unknown as HTMLElement,
    "inventory",
    {},
    (view, row) => {
      selected(row.key);
      latest = tree.reveal(view, row.key);
    },
    vi.fn(),
    vi.fn(),
  );
  const row = (key: string) => ({
    key,
    title: key,
    hasChildren: key === "root",
  });
  let finish!: (parents: string[]) => void;
  const ancestors = new Promise<string[]>((resolve) => {
    finish = resolve;
  });
  const roots = vi.fn(async () => [row("root")]);
  tree.connect({
    roots,
    children: async () => [row("A")],
    search: async () => [row("B")],
    ancestors: () => ancestors,
  } as never);
  tree.search("B");
  await vi.advanceTimersByTimeAsync(121);
  const hit = () => list.children[0].children[0].children[1];
  const pending = tree.reveal("inventory", "A");
  hit().onclick!();
  await latest;
  finish(["root"]);
  await pending;
  expect(selected).toHaveBeenCalledWith("B");
  expect(hit().dataset.rowKey).toBe("B");
  expect(roots).toHaveBeenCalledOnce();
  tree.dispose();
});
