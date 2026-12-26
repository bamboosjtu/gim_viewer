import { afterEach, expect, it, vi } from "vitest";
import type { Input, Output } from "../protocol";
import type { MobileModelInput } from "../modelTypes";

const mocked = vi.hoisted(() => ({
  build: vi.fn(),
  flush: vi.fn(),
  close: vi.fn(),
  save: vi.fn(),
}));
vi.mock("../model", () => ({ buildMobileModel: mocked.build }));
vi.mock("../cache", () => ({
  createSemanticCache: () => ({
    flush: mocked.flush,
    close: mocked.close,
    save: mocked.save,
    reads: [],
    writes: ["source"],
    failures: [],
  }),
}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it.each([true, false])(
  "drains completed domains on switch (ready already published = %s)",
  async (ready) => {
    vi.resetModules();
    const messages: Output[] = [];
    const worker = {
      onmessage: undefined as
        ((e: { data: Input }) => Promise<void>) | undefined,
      postMessage: (message: Output) => messages.push(message),
    };
    vi.stubGlobal("self", worker);
    let commit!: () => void;
    mocked.flush.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          commit = resolve;
        }),
    );
    mocked.build.mockImplementation(async (input: MobileModelInput) => {
      await input.cache!.save("source", "identity", {});
      if (!ready) await input.readText("source.cbm");
      return {
        summary: {},
        roots: (view: string) => [
          { key: view, title: view, hasChildren: true },
        ],
      };
    });
    await import("../semantic.worker");
    const opening = worker.onmessage!({
      data: {
        type: "open",
        sourceSha256: "A",
        kind: "substation",
        entries: [{ id: 1, bytes: 8, path: "source.cbm" }],
      },
    });
    await vi.waitFor(() =>
      expect(messages.some((m) => m.type === (ready ? "ready" : "read"))).toBe(
        true,
      ),
    );
    if (ready) {
      const opened = messages.find((m) => m.type === "ready");
      for (const view of [
        "inventory",
        "composition",
        "source",
        "assembly",
      ] as const) {
        expect(opened?.roots[view]).toEqual([
          { key: view, title: view, hasChildren: true },
        ]);
      }
      expect(messages.some((m) => m.type === "cache-settled")).toBe(false);
    }
    const closing = worker.onmessage!({ data: { type: "close" } });
    expect(mocked.flush).toHaveBeenCalledTimes(1);
    expect(mocked.close).not.toHaveBeenCalled();
    expect(messages.some((m) => m.type === "closed")).toBe(false);
    commit();
    await Promise.all([closing, opening]);
    expect(mocked.close).toHaveBeenCalledOnce();
    expect(messages.at(-1)?.type).toBe("closed");
    expect(messages.filter((m) => m.type === "ready")).toHaveLength(
      ready ? 1 : 0,
    );
  },
);
