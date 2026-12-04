import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import {
  MOBILE_COMMANDS,
  type MobileSourceSession,
} from "@gim/contracts-native";
import {
  DatasetQueryError,
  parsePluginManifest,
  type DatasetErrorCode,
  type DatasetHost,
  type DatasetRequest,
  type DatasetRow,
  type PluginProjectSession,
} from "@gim/plugin-api";
import type {
  PanelInstallation,
  PanelProject,
  PluginPanelAdapter,
} from "@gim/plugin-ui";

type Row = PanelInstallation & { runtimeUnavailableReason?: string | null };
type Reply =
  { ok: true; rows: DatasetRow[] } | { ok: false; code: DatasetErrorCode };

function sourceSession(
  scope: PluginProjectSession | null,
): MobileSourceSession | null {
  if (!scope) return null;
  return {
    id: scope.project.projectId,
    sourceSha256: scope.project.sourceSha256,
    generation: scope.sessionGeneration,
  };
}

function request<T>(
  args: Record<string, unknown>,
  progress?: Channel<{ pages: number }>,
) {
  const payload = progress ? { request: args, progress } : { request: args };
  return invoke<T>(MOBILE_COMMANDS.plugin_management, payload).catch(
    (error: unknown) => {
      const message =
        typeof error === "object" && error !== null && "message" in error
          ? String(error.message)
          : "插件管理操作失败";
      throw new Error(message);
    },
  );
}

async function execute(
  item: Row,
  query: DatasetRequest | null,
  signal: AbortSignal,
  publish: (pages: number) => void,
) {
  if (item.runtimeUnavailableReason) throw new DatasetQueryError("unsupported");
  const identity = {
    installationId: item.installationId,
    revision: item.configRevision,
  };
  const session = sourceSession(query?.context ?? null);
  const { token } = await request<{ token: string }>({
    action: "prepare",
    ...identity,
    sourceSession: session,
  });
  const cancel = () => {
    void request({
      action: "cancel",
      installationId: item.installationId,
      token,
    }).catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    if (signal.aborted) throw new DatasetQueryError("failed");
    const progress = new Channel<{ pages: number }>();
    progress.onmessage = ({ pages }) => {
      if (!signal.aborted && Number.isSafeInteger(pages) && pages > 0)
        publish(pages);
    };
    const result = await request<Reply>(
      {
        action: "execute",
        ...identity,
        token,
        sourceSession: session,
        datasetId: query?.datasetId ?? null,
        inputs: query?.inputs ?? {},
        requestId: query?.requestId ?? 0,
      },
      progress,
    );
    if (!result.ok) throw new DatasetQueryError(result.code);
    return result.rows;
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
  }
}

export async function mobileHasProjectDatasets(
  project: PanelProject,
): Promise<boolean> {
  if (!isTauri()) return false;
  return await request<boolean>({
    action: "hasDatasets",
    sourceSession: sourceSession(project),
  });
}

class MobilePluginPanel implements PluginPanelAdapter {
  private readonly registered = new Map<string, Row>();
  private connection?: AbortController;
  private generation = 0;

  constructor(
    private readonly currentProject: () => PanelProject | null,
    readonly datasets: DatasetHost,
  ) {}

  private mutate(
    action: string,
    installationId: string,
    args: Record<string, unknown> = {},
    expectedProject?: PanelProject | null,
  ) {
    const revision = this.registered.get(installationId)?.configRevision;
    if (revision === undefined)
      return Promise.reject(new Error("插件状态已变化，请刷新"));
    if (
      expectedProject !== undefined &&
      expectedProject !== this.currentProject()
    )
      return Promise.reject(new Error("当前工程已切换，请刷新"));
    this.connection?.abort();
    this.datasets.cancel();
    return request<void>({ action, installationId, revision, ...args });
  }

  async read() {
    const project = this.currentProject();
    const stamp = ++this.generation;
    this.connection?.abort();
    if (!isTauri()) return { project, installations: [] };
    const rows = await request<Row[]>({
      action: "list",
      sourceSession: sourceSession(project),
    });
    const installations = rows.map((row) => ({
      ...row,
      manifest: parsePluginManifest(row.manifest),
    }));
    if (project !== this.currentProject())
      throw new Error("当前工程已切换，请刷新");
    for (const [id, old] of this.registered) {
      if (stamp !== this.generation) throw new Error("插件列表已刷新");
      if (
        installations.some(
          (item) =>
            item.installationId === id &&
            item.configRevision === old.configRevision &&
            item.runtimeUnavailableReason === old.runtimeUnavailableReason,
        )
      )
        continue;
      await this.datasets.uninstall(old.manifest.id);
      this.registered.delete(id);
    }
    if (stamp !== this.generation) throw new Error("插件列表已刷新");
    for (const item of installations) this.register(item);
    return { project, installations };
  }

  private register(item: Row) {
    if (this.registered.has(item.installationId)) return;
    this.datasets.register(
      item.manifest,
      () => ({
        query: (input, signal, progress) =>
          execute(item, input, signal, progress),
        dispose() {},
      }),
      item.installationId,
    );
    if (item.enabled && !item.runtimeUnavailableReason)
      this.datasets.enable(item.manifest.id);
    this.registered.set(item.installationId, item);
  }

  async install() {
    if (!isTauri()) throw new Error("本地插件安装需要 Android 应用。");
    this.connection?.abort();
    this.datasets.cancel();
    await request<void>({ action: "install" });
  }
  setEnabled(id: string, enabled: boolean) {
    return this.mutate("setEnabled", id, { enabled });
  }
  uninstall(id: string) {
    return this.mutate("uninstall", id);
  }
  rollback(id: string) {
    return this.mutate("rollback", id);
  }
  saveSettings(
    id: string,
    project: PanelProject | null,
    changes: Readonly<Record<string, string>>,
  ) {
    return this.mutate(
      "saveSettings",
      id,
      { sourceSession: sourceSession(project), changes },
      project,
    );
  }
  clearBinding(id: string, project: PanelProject) {
    return this.mutate(
      "clearBinding",
      id,
      { sourceSession: sourceSession(project) },
      project,
    );
  }
  async testConnection(id: string) {
    const item = this.registered.get(id);
    if (!item?.enabled) throw new Error("插件未启用");
    if (item.runtimeUnavailableReason)
      throw new Error(item.runtimeUnavailableReason);
    this.connection?.abort();
    this.connection = new AbortController();
    await execute(item, null, this.connection.signal, () => {});
  }
  dispose() {
    ++this.generation;
    this.connection?.abort();
    this.datasets.setContext(null);
  }
}

export function createMobilePluginPanelAdapter(
  currentProject: () => PanelProject | null,
  datasets: DatasetHost,
) {
  return new MobilePluginPanel(currentProject, datasets);
}
