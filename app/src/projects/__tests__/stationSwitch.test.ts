import type { ProjectMeta } from "@gim/contracts-native";
import { afterEach, expect, it, vi } from "vitest";
import { ProjectHost } from "../projectHost";
import {
  inspectSourceProject,
  mountSourceWorkspace,
  type SourceInspection,
} from "../sourceWorkspace";
import {
  beginSourceSession,
  prepareSourceCatalog,
} from "../../native/projectSource";

vi.mock("../../native/projectSource", () => ({
  beginSourceSession: vi.fn(),
  prepareSourceCatalog: vi.fn(),
  closeSourceSession: vi.fn(),
}));
const mounted: SourceInspection[] = [];
vi.mock("../sourceWorkspace", () => ({
  inspectSourceProject: vi.fn(),
  mountSourceDirectory: vi.fn(),
  mountSourceWorkspace: vi.fn(),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  mounted.length = 0;
});

function fixture() {
  let generation = 0;
  vi.mocked(mountSourceWorkspace).mockImplementation(
    async (_container, _meta, _session, _signal, _projects, inspection) => {
      mounted.push(inspection!);
      return { kind: inspection!.kind, dispose() {} };
    },
  );
  vi.mocked(beginSourceSession).mockImplementation(async (id) => ({
    id,
    sourceSha256: id,
    generation: ++generation,
  }));
  vi.mocked(inspectSourceProject).mockImplementation(
    async (_meta, session) => ({
      kind: "substation",
      rootEntry: "project.cbm",
      directoryBytes: 256,
      entries: [{ id: 1, path: session.id + ".ifc", bytes: 64 }],
    }),
  );
  vi.stubGlobal("document", {
    getElementById: () => ({
      insertBefore() {},
      classList: { add() {}, remove() {} },
    }),
    createElement: () => ({ toggleAttribute() {}, remove() {} }),
  });
  vi.stubGlobal("localStorage", { setItem() {} });
  const host = new ProjectHost();
  return {
    host,
    open: (id: string) =>
      host.open(
        {
          id,
          sha256: id,
          sourceMagic: "GIMPKGS",
          projectType: "substation",
          rootEntry: "project.cbm",
        } as ProjectMeta,
        () => true,
        () => {},
      ),
  };
}

it("reuses A's directory on A/B/A only after validating the new native session", async () => {
  const { host, open } = fixture();
  await open("A");
  await open("B");
  await open("A");
  expect(mounted[2]).toBe(mounted[0]);
  expect(mounted[2].entries[0].path).toBe("A.ifc");
  expect(inspectSourceProject).toHaveBeenCalledTimes(2);
  expect(prepareSourceCatalog).toHaveBeenCalledTimes(3);
  expect(host.session?.generation).toBe(3);
  vi.mocked(prepareSourceCatalog).mockRejectedValueOnce(
    Error("source changed"),
  );
  await expect(open("A")).rejects.toThrow("source changed");
  expect(mounted).toHaveLength(3);
  host.clearRecent();
  await open("A");
  expect(mounted[3]).not.toBe(mounted[0]);
  expect(inspectSourceProject).toHaveBeenCalledTimes(3);
  host.forget("A");
  await open("A");
  expect(mounted[4]).not.toBe(mounted[3]);
  expect(inspectSourceProject).toHaveBeenCalledTimes(4);
});

it("waits for an already closing workspace before reopening that source", async () => {
  const { host, open } = fixture();
  let finish!: () => void;
  const draining = new Promise<void>((resolve) => {
    finish = resolve;
  });
  vi.mocked(mountSourceWorkspace).mockResolvedValueOnce({
    kind: "substation",
    dispose: () => draining,
  });
  await open("A");
  const closing = host.close();
  const reopening = open("A");
  await Promise.resolve();
  expect(beginSourceSession).toHaveBeenCalledTimes(1);
  finish();
  await Promise.all([closing, reopening]);
  expect(beginSourceSession).toHaveBeenCalledTimes(2);
  expect(inspectSourceProject).toHaveBeenCalledOnce();
});

it("evicts the least recently opened directory and retries incomplete inspections", async () => {
  const { open } = fixture();
  await open("A");
  await open("B");
  await open("A");
  await open("C");
  vi.mocked(inspectSourceProject).mockResolvedValueOnce({
    kind: "substation",
    rootEntry: "project.cbm",
    directoryBytes: 10,
    entries: [],
    diagnostic: "partial read",
  });
  await open("B");
  await open("B");
  expect(inspectSourceProject).toHaveBeenCalledTimes(5);
});
