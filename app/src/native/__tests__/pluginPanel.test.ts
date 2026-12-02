import { beforeEach, describe, expect, it, vi } from "vitest";
import { DatasetHost } from "@gim/plugin-api";
import { MOBILE_COMMANDS } from "@gim/contracts-native";
import { createMobilePluginPanelAdapter } from "../pluginPanel";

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
  it("binds mutations to the displayed installation revision and rejects a superseded project", async () => {
    const a = "a".repeat(64);
    let sha = a;
    const adapter = createMobilePluginPanelAdapter(
      () => ({ name: "Test", sourceSha256: sha, sessionGeneration: 1 }),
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
    await adapter.setEnabled("local", false);
    expect(invoke).toHaveBeenLastCalledWith(MOBILE_COMMANDS.plugin_management, {
      request: {
        action: "setEnabled",
        installationId: "local",
        revision: 3,
        enabled: false,
      },
    });
    sha = "b".repeat(64);
    await expect(adapter.clearBinding!("local", a)).rejects.toThrow(
      "工程已切换",
    );
    expect(invoke).toHaveBeenCalledTimes(2);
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
