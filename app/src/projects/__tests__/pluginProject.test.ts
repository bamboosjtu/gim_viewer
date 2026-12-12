import type { ProjectMeta } from "@gim/contracts-native";
import type { PluginProjectType } from "@gim/plugin-api";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  beginSourceSession,
  closeSourceSession,
  publishProjectRoute,
} from "../../native/projectSource";
import { ProjectHost } from "../projectHost";
import { inspectSourceProject, mountSourceWorkspace, mountSourceDirectory } from "../sourceWorkspace";

vi.mock("../../native/projectSource", () => ({
  beginSourceSession: vi.fn(),
  closeSourceSession: vi.fn(),
  prepareSourceCatalog: vi.fn(),
  publishProjectRoute: vi.fn(),
}));
vi.mock("../sourceWorkspace", () => ({
  inspectSourceProject: vi.fn(),
  mountSourceWorkspace: vi.fn(),
  mountSourceDirectory: vi.fn(),
}));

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
  vi.mocked(mountSourceDirectory).mockImplementation((_container, _meta, _session, inspection) => ({
    kind: inspection.kind, rootEntry: inspection.rootEntry, dispose: vi.fn(),
  }));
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
  expect(host.pluginProject).toBeNull();
  host.activateLine(line, sha, sha);
  const first = host.pluginProject;
  expect(first?.project.projectType).toBe("transmission_line");
  expect(inspectSourceProject).not.toHaveBeenCalled();
  await host.open(line, current, showProjects);
  expect(first?.signal.aborted).toBe(true);
  expect(closeSourceSession).toHaveBeenCalledWith({ id: sha, sourceSha256: sha, generation: 1 });
  expect(host.pluginProject).toBeNull();
  expect(() => host.activateLine(line, sha, "another")).toThrow();
  host.activateLine(line, sha, sha);
  expect(host.pluginProject?.sessionGeneration).toBe(2);
});

it("recovers a source-only station but honors current directory and line resource limits", async () => {
  const host = new ProjectHost();
  const stored = { ...meta, projectType: "source_only" };
  const station = {
    kind: "substation" as const,
    entries: [],
    rootEntry: "project.cbm",
    directoryBytes: 100,
  };
  vi.mocked(inspectSourceProject).mockResolvedValue(station);
  await host.open(stored, current, showProjects);
  expect(publishProjectRoute).toHaveBeenCalledWith(host.session, station.kind, station.rootEntry);
  expect(host.pluginProject?.project.projectType).toBe("substation");
  await host.open(
    { ...stored, projectType: station.kind, rootEntry: station.rootEntry },
    current,
    showProjects,
  );
  expect(mountSourceWorkspace).toHaveBeenCalledTimes(2);
  expect(inspectSourceProject).toHaveBeenCalledOnce();
  await host.open(stored, current, showProjects, "本次资源不足");
  expect(mountSourceDirectory).toHaveBeenCalledOnce();
  host.clearRecent();
  vi.mocked(inspectSourceProject).mockResolvedValue({ kind: "transmission_line", entries: [] });
  await host.open({ ...stored, sourceMagic: "GIMPKGT" }, current, showProjects);
  expect(mountSourceDirectory).toHaveBeenCalledTimes(2);
  expect(publishProjectRoute).toHaveBeenCalledOnce();
  await host.close();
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
