import { PanelRegistry } from '@gim/plugin-ui/registry';
import { Channel, invoke } from '@tauri-apps/api/core';
import { DESKTOP_COMMANDS } from '@gim/contracts-native';
import {
  DatasetQueryError,
  type DatasetErrorCode,
  type DatasetHost,
  type DatasetRequest,
  type DatasetRow,
  type PluginProjectSession,
  type PluginProjectType,
} from '@gim/plugin-api';
import type { PanelInstallation, PanelProject, PluginPanelAdapter } from '@gim/plugin-ui';
import type { AppState } from '../../app/state.js';

type Reply = { ok: true; rows: DatasetRow[] } | { ok: false; code: DatasetErrorCode };

const PROJECT_TYPES: readonly PluginProjectType[] = [
  'transmission_line',
  'substation',
  'equipment',
  'hybrid',
  'unknown',
];

function projectType(state: AppState): PluginProjectType {
  const kind = state.currentProjectType;
  return PROJECT_TYPES.find((type) => type === kind) ?? 'unknown';
}

function projectFor(state: AppState): PanelProject | null {
  const session = state.captureProjectSession();
  if (!state.isCurrentSession(session)) return null;
  const { projectId: id, sourceSha256: sha, generation } = session;
  if (id == null || !sha || !/^[a-f0-9]{64}$/i.test(sha)) return null;
  const context: PluginProjectSession = {
    project: {
      projectId: String(id),
      sourceSha256: sha.toLowerCase(),
      projectType: projectType(state),
      name: state.projectName || '未命名工程',
      externalProperties: {},
    },
    sessionGeneration: generation,
  };
  return context;
}

export function desktopHasDatasets(project: PanelProject) {
  return request<boolean>({ action: 'hasDatasets', project: nativeProject(project) });
}

function request<T>(args: Record<string, unknown>, progress?: Channel<{ pages: number }>) {
  const payload = progress ? { request: args, progress } : { request: args };
  return invoke<T>(DESKTOP_COMMANDS.plugin_management, payload);
}

function nativeProject(project: PanelProject | null) {
  if (!project) return null;
  return {
    projectId: project.project.projectId,
    sourceSha256: project.project.sourceSha256,
    projectType: project.project.projectType,
    name: project.project.name,
    externalProperties: project.project.externalProperties,
    sessionGeneration: project.sessionGeneration,
  };
}

function sameProject(left: PanelProject | null, right: PanelProject | null): boolean {
  if (!left || !right) return left === right;
  return (
    left.project.projectId === right.project.projectId &&
    left.project.sourceSha256 === right.project.sourceSha256 &&
    left.project.projectType === right.project.projectType &&
    left.project.name === right.project.name &&
    left.sessionGeneration === right.sessionGeneration
  );
}

async function execute(
  item: PanelInstallation,
  query: DatasetRequest | null,
  signal: AbortSignal,
  publish: (pages: number) => void,
) {
  if (item.runtimeUnavailableReason) throw new DatasetQueryError('unsupported');
  if (signal.aborted) throw new DatasetQueryError('failed');
  const { requestId } = await request<{ requestId: number }>({ action: 'prepare' });
  const project = query?.context.project
    ? {
        project: query.context.project,
        sessionGeneration: query.context.sessionGeneration,
      }
    : null;
  const cancelled = () => {
    void request({ action: 'cancel', requestId }).catch(() => {});
  };
  signal.addEventListener('abort', cancelled, { once: true });
  try {
    if (signal.aborted) throw new DatasetQueryError('failed');
    const progress = query ? new Channel<{ pages: number }>() : undefined;
    if (progress) {
      progress.onmessage = ({ pages }) => {
        if (!signal.aborted && Number.isSafeInteger(pages) && pages > 0) publish(pages);
      };
    }
    const result = await request<Reply>(
      query
        ? {
            action: 'query',
            installationId: item.installationId,
            revision: item.configRevision,
            project: nativeProject(project),
            datasetId: query.datasetId,
            requestId,
            inputs: query.inputs,
          }
        : {
            action: 'testConnection',
            installationId: item.installationId,
            revision: item.configRevision,
            requestId,
          },
      progress,
    );
    if (!result.ok) throw new DatasetQueryError(result.code);
    return result.rows;
  } finally {
    signal.removeEventListener('abort', cancelled);
    cancelled();
  }
}

class DesktopPluginPanel extends PanelRegistry implements PluginPanelAdapter {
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
    if (revision === undefined) return Promise.reject(new Error('插件状态已变化，请刷新'));
    if (expectedProject !== undefined && !sameProject(expectedProject, this.currentProject()))
      return Promise.reject(new Error('当前工程已切换，请刷新'));
    this.cancelRequests();
    return request<void>({ action, installationId, revision, ...args });
  }

  async read() {
    const project = this.currentProject();
    const installations = await this.readInstallations(
      () => request<PanelInstallation[]>({ action: 'list', project: nativeProject(project) }),
      () => sameProject(project, this.currentProject()),
    );
    return { project, installations };
  }

  async install() {
    this.cancelRequests();
    await request<void>({ action: 'install' });
  }
  setEnabled(id: string, enabled: boolean) {
    return this.mutate('setEnabled', id, { enabled });
  }
  uninstall(id: string) {
    return this.mutate('uninstall', id);
  }
  rollback(id: string) {
    return this.mutate('rollback', id);
  }
  saveSettings(
    id: string,
    project: PanelProject | null,
    changes: Readonly<Record<string, string>>,
  ) {
    return this.mutate('saveSettings', id, { project: nativeProject(project), changes }, project);
  }
  clearBinding(id: string, project: PanelProject) {
    return this.mutate('clearBinding', id, { project: nativeProject(project) }, project);
  }
}

export function createDesktopPluginPanelAdapter(
  currentProject: () => PanelProject | null,
  datasets: DatasetHost,
) {
  return new DesktopPluginPanel(currentProject, datasets);
}

export { projectFor as desktopPluginProject };
