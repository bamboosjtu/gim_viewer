import {
  parsePluginManifest,
  type DatasetHost,
  type DatasetRequest,
  type DatasetRow,
} from "@gim/plugin-api";
import type { PanelInstallation } from "./contracts";

type Execute = (
  item: PanelInstallation,
  query: DatasetRequest | null,
  signal: AbortSignal,
  publish: (pages: number) => void,
) => Promise<readonly DatasetRow[]>;

/** Per-panel registrations only. Each host owns session identity, IPC and execution. */
export abstract class PanelRegistry {
  protected readonly registered = new Map<string, PanelInstallation>();
  private generation = 0;
  private connection?: AbortController;
  private removing?: Promise<void>;

  protected constructor(
    readonly datasets: DatasetHost,
    private readonly execute: Execute,
  ) {}

  protected cancelRequests() {
    this.connection?.abort();
    this.datasets.cancel();
  }

  protected async readInstallations(
    list: () => Promise<PanelInstallation[]>,
    current: () => boolean,
  ) {
    const stamp = ++this.generation;
    this.connection?.abort();
    const assertCurrent = () => {
      if (stamp !== this.generation) throw new Error("插件列表已刷新");
      if (!current()) throw new Error("当前工程已切换，请刷新");
    };
    const rows = await list();
    assertCurrent();
    const installations = rows.map((row) => ({
      ...row,
      manifest: parsePluginManifest(row.manifest),
    }));
    const byId = new Map(installations.map((row) => [row.installationId, row]));
    // A newer refresh must never reuse a runtime whose teardown has already begun.
    if (this.removing) await this.removing;
    assertCurrent();
    for (const [id, old] of this.registered) {
      const item = byId.get(id);
      if (
        item &&
        item.configRevision === old.configRevision &&
        item.runtimeUnavailableReason === old.runtimeUnavailableReason &&
        item.enabled === old.enabled &&
        item.manifest.id === old.manifest.id
      )
        continue;
      this.removing = this.datasets.uninstall(old.manifest.id);
      try {
        await this.removing;
        this.registered.delete(id);
      } finally {
        this.removing = undefined;
      }
      assertCurrent();
    }
    for (const item of installations) {
      if (this.registered.has(item.installationId)) continue;
      this.datasets.register(
        item.manifest,
        () => ({
          query: (input, signal, progress) =>
            this.execute(item, input, signal, progress),
          dispose() {},
        }),
        item.installationId,
      );
      if (item.enabled && !item.runtimeUnavailableReason)
        this.datasets.enable(item.manifest.id);
      this.registered.set(item.installationId, item);
    }
    return installations;
  }
  async testConnection(id: string) {
    const item = this.registered.get(id);
    if (!item?.enabled) throw new Error("插件未启用");
    if (item.runtimeUnavailableReason)
      throw new Error(item.runtimeUnavailableReason);
    this.connection?.abort();
    this.connection = new AbortController();
    await this.execute(item, null, this.connection.signal, () => {});
  }

  dispose() {
    ++this.generation;
    this.connection?.abort();
    this.datasets.setContext(null);
  }
}
