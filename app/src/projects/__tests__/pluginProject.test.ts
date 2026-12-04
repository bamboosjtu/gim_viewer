import type { ProjectMeta } from "@gim/contracts-native";
import type { PluginProjectType } from "@gim/plugin-api";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  beginSourceSession,
  closeSourceSession,
  publishProjectRoute,
} from "../../native/projectSource";
import { ProjectHost } from "../projectHost";
import { inspectSourceProject, mountSourceWorkspace } from "../sourceWorkspace";

vi.mock("../../native/projectSource", () => ({
  beginSourceSession: vi.fn(),
  closeSourceSession: vi.fn(),
  prepareSourceCatalog: vi.fn(),
  publishProjectRoute: vi.fn(),
}));
vi.mock("../sourceWorkspace", () => ({
  inspectSourceProject: vi.fn(),
  mountSourceWorkspace: vi.fn(),
  mountSourceDirectory: vi.fn(() => ({ dispose: vi.fn() })),
}));
vi.mock("../sceneRecovery", () => ({ SceneRecovery: vi.fn() }));

const sha = "c".repeat(64);
const meta = {
  id: sha,
  sha256: sha,
  name: "Project sample",
  sourceMagic: "GIMPKGS",
} as ProjectMeta;
const current = () => true;
const showProjects = () => {};
let generation = 0;

beforeEach(() => {
  generation = 0;
  const root = { insertBefore: vi.fn(), classList: { add: vi.fn(), remove: vi.fn() } };
  vi.stubGlobal("document", {
    getElementById: () => root,
    createElement: () => ({ toggleAttribute: vi.fn(), remove: vi.fn() }),
  });
  vi.stubGlobal("localStorage", { setItem: vi.fn() });
  vi.mocked(beginSourceSession).mockImplementation((id) =>
    Promise.resolve({ id, sourceSha256: id, generation: ++generation }),
  );
  vi.mocked(mountSourceWorkspace).mockImplementation(async (
    _container, _meta, _session, _signal, _projects, inspection,
  ) => ({ kind: inspection?.kind ?? "unknown", rootEntry: inspection?.rootEntry, dispose: vi.fn() }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it.each<PluginProjectType>(["substation", "equipment", "hybrid", "unknown"])(
  "publishes the inspected %s project without requiring line objects",
  async (kind) => {
    vi.mocked(inspectSourceProject).mockResolvedValue({ kind, entries: [] });
    const host = new ProjectHost();
    await host.open(meta, current, showProjects);
    expect(host.pluginProject?.project).toEqual({
      projectId: sha,
      sourceSha256: sha,
      name: meta.name,
      projectType: kind,
      externalProperties: {},
    });
    expect(publishProjectRoute).toHaveBeenCalledWith(host.session, kind, undefined);
    const old = host.pluginProject;
    await host.close();
    expect(host.pluginProject).toBeNull();
    expect(old?.signal.aborted).toBe(true);
  },
);

it("expires the former context when reopening the same line before building its map", async () => {
  const host = new ProjectHost();
  const line = { ...meta, sourceMagic: "GIMPKGT" };
  expect(await host.open(line, current, showProjects)).toBe(false);
  const first = host.pluginProject;
  expect(first?.project.projectType).toBe("transmission_line");
  expect(inspectSourceProject).not.toHaveBeenCalled();
  await host.open(line, current, showProjects);
  expect(first?.signal.aborted).toBe(true);
  expect(closeSourceSession).toHaveBeenCalledWith({ id: sha, sourceSha256: sha, generation: 1 });
  expect(host.pluginProject?.sessionGeneration).toBe(2);
});

it("does not publish plugin context for an inspection that loses its source session", async () => {
  const host = new ProjectHost();
  let active = true;
  vi.mocked(inspectSourceProject).mockImplementation(async () => {
    await Promise.resolve();
    active = false;
    return { kind: "substation", entries: [] };
  });
  await host.open(meta, () => active, showProjects);
  expect(host.pluginProject).toBeNull();
  expect(mountSourceWorkspace).not.toHaveBeenCalled();
});
