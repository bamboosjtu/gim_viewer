import { afterEach, expect, it, vi } from "vitest";
import { SceneRecovery } from "../sceneRecovery";

afterEach(() => {
  vi.unstubAllGlobals();
});
it("keeps source-specific recovery after a lost context and permits an explicit retry", () => {
  const items = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => items.set(k, v),
    removeItem: (k: string) => items.delete(k),
  });
  const a = new SceneRecovery("a"),
    b = new SceneRecovery("b");
  a.mark("loading");
  expect(a.notice()).toContain("中断");
  a.mark("lost");
  a.finish();
  expect(new SceneRecovery("a").notice()).toContain("图形");
  expect(b.notice()).toBeUndefined();
  a.mark("loading");
  a.finish();
  expect(a.notice()).toBeUndefined();
  a.mark("loading");
  b.mark("lost");
  a.reset();
  expect(a.notice()).toBeUndefined();
  expect(b.notice()).toContain("图形");
  b.reset();
  expect(b.notice()).toBeUndefined();
});
