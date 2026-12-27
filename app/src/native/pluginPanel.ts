import { PanelRegistry } from "@gim/plugin-ui/registry";
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import {
  MOBILE_COMMANDS,
  type MobileSourceSession,
} from "@gim/contracts-native";
import {
  DatasetQueryError,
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
  item: PanelInstallation,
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

class MobilePluginPanel extends PanelRegistry implements PluginPanelAdapter {
  constructor(
    private readonly currentProject: () => PanelProject | null,
    datasets: DatasetHost,
  ) {
    super(datasets, execute);
  }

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
    this.cancelRequests();
    return request<void>({ action, installationId, revision, ...args });
  }

  async read() {
    const project = this.currentProject();
    if (!isTauri()) return { project, installations: [] };
    const installations = await this.readInstallations(
      () =>
        request<PanelInstallation[]>({
          action: "list",
          sourceSession: sourceSession(project),
        }),
      () => project === this.currentProject(),
    );
    return { project, installations };
  }

  async install() {
    if (!isTauri()) throw new Error("本地插件安装需要 Android 应用。");
    this.cancelRequests();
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
}

export function createMobilePluginPanelAdapter(
  currentProject: () => PanelProject | null,
  datasets: DatasetHost,
) {
  return new MobilePluginPanel(currentProject, datasets);
}
