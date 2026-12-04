import { beforeEach, describe, expect, it, vi } from "vitest";
import { DatasetHost, type PluginProjectSession } from "@gim/plugin-api";
import { MOBILE_COMMANDS } from "@gim/contracts-native";
import { createMobilePluginPanelAdapter, mobileHasProjectDatasets } from "../pluginPanel";

const { invoke, isTauri } = vi.hoisted(() => ({
  invoke: vi.fn(),
  isTauri: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri }));
const manifest = {
  id: "notes",
  name: "Notes",
  version: "1",
  publisher: "Test",
  hostApi: 1,
  entry: "plugin.js",
  assets: [],
  domains: [],
  capabilities: [],
  settings: [],
  datasets: [],
};

describe("mobile plugin management adapter", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    isTauri.mockReturnValue(true);
    invoke.mockResolvedValue(undefined);
  });
  it("rejects a stale form after reopening the same registered source", async () => {
    const a = "a".repeat(64);
    const first: PluginProjectSession = {
      project: {
        projectId: a,
        sourceSha256: a,
        projectType: "substation",
        name: "Test",
        externalProperties: {},
      },
      sessionGeneration: 1,
    };
    let active = first;
    const adapter = createMobilePluginPanelAdapter(
      () => active,
      new DatasetHost(),
    );
    invoke.mockResolvedValueOnce([
      {
        installationId: "local",
        manifest,
        enabled: true,
        configRevision: 3,
        values: {},
        storedSecrets: [],
        runtimeUnavailableReason: "Unavailable",
      },
    ]);
    expect((await adapter.read()).installations[0].manifest.id).toBe("notes");
    expect(invoke).toHaveBeenLastCalledWith(MOBILE_COMMANDS.plugin_management, {
      request: { action: "list", sourceSession: { id: a, sourceSha256: a, generation: 1 } },
    });
    await adapter.setEnabled("local", false);
    expect(invoke).toHaveBeenLastCalledWith(MOBILE_COMMANDS.plugin_management, {
      request: {
        action: "setEnabled",
        installationId: "local",
        revision: 3,
        enabled: false,
      },
    });
    active = { ...first, sessionGeneration: 2 };
    await expect(adapter.clearBinding("local", first)).rejects.toThrow(
      "工程已切换",
    );
    await expect(adapter.saveSettings("local", first, { code: "TEST" })).rejects.toThrow(
      "工程已切换",
    );
    expect(invoke).toHaveBeenCalledTimes(2);
    invoke.mockResolvedValueOnce(true);
    expect(await mobileHasProjectDatasets(active)).toBe(true);
    expect(invoke).toHaveBeenLastCalledWith(MOBILE_COMMANDS.plugin_management, {
      request: { action: "hasDatasets", sourceSession: { id: a, sourceSha256: a, generation: 2 } },
    });
  });

  it("shows an empty inventory and an explicit install limitation in browser previews", async () => {
    isTauri.mockReturnValue(false);
    const adapter = createMobilePluginPanelAdapter(
      () => null,
      new DatasetHost(),
    );
    expect((await adapter.read()).installations).toEqual([]);
    await expect(adapter.install()).rejects.toThrow("Android");
    expect(invoke).not.toHaveBeenCalled();
  });
});
