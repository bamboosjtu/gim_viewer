import type { ProjectMeta } from "@gim/contracts-native";
import { afterEach, expect, it, vi } from "vitest";
import {
  beginSourceSession,
  prepareSourceCatalog,
} from "../../native/projectSource";
import { clearSemanticCache } from "../semantic/cache";
import { ProjectHost } from "../projectHost";

vi.mock("../../native/projectSource", () => ({
  systemMemoryBytes: vi.fn().mockResolvedValue(null),
  beginSourceSession: vi.fn(),
  prepareSourceCatalog: vi.fn(),
  closeSourceSession: vi.fn(),
}));
vi.mock("../semantic/cache", () => ({ clearSemanticCache: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it.each([false, true])(
  "opens a private source with explicit repair = %s",
  async (repair) => {
    vi.stubGlobal("document", { getElementById: () => null });
    const session = { id: "sha", sourceSha256: "sha", generation: 1 };
    const meta = { id: "sha", sourceMagic: "GIMPKGS" } as ProjectMeta;
    const order: string[] = [];
    let current = true;
    vi.mocked(beginSourceSession).mockResolvedValue(session);
    vi.mocked(clearSemanticCache).mockImplementation(async () => {
      order.push("clear");
    });
    vi.mocked(prepareSourceCatalog).mockImplementation(async () => {
      order.push("prepare");
      current = false;
    });
    await new ProjectHost().open(
      meta,
      () => current,
      () => {},
      repair,
    );
    expect(order).toEqual(repair ? ["clear", "prepare"] : ["prepare"]);
    expect(prepareSourceCatalog).toHaveBeenCalledWith(session, repair);
    if (repair)
      expect(clearSemanticCache).toHaveBeenCalledWith(session.sourceSha256);
  },
);
