import { projectPresentation } from '../../services/presentation/projectPresentationPort.js';
import { projectOpenPresentation } from '../../services/presentation/projectOpenPresentationPort.js';
import {
  scheduleHideLoading,
  showLoading,
  hideLoading,
} from '../../services/project/gimOpenCore.js';
import type { AppState } from '../state.js';
import type { ProjectLoadSession } from '../../shared/projectSession.js';
import { isTauri } from '@desktop/runtime.js';
import { openIfcFilePaths } from '@desktop/fileDialog.js';
import { logger } from '../../utils/logger.js';

/** File choice belongs to UI; loading and source/session ownership belong here. */
export async function openIfcWithDialog(
  state: AppState,
  showMessage: (text: string) => void,
): Promise<void> {
  const native = isTauri(),
    presentation = projectOpenPresentation();
  const session = state.captureProjectSession();
  if (!state.isCurrentSession(session)) return;
  const paths = native ? await openIfcFilePaths() : null,
    files = native ? null : await presentation.chooseIfc();
  if (!state.isCurrentSession(session) || (native ? !paths?.length : !files?.length)) return;
  const scope = state.sessionScope(session);
  const ownsControls = state.projectSession.claimAttachmentControls();
  const current = () => scope.isCurrent() && ownsControls();
  presentation.setBusy('ifc', true);
  const releaseControls = scope.own(() => {
    if (!ownsControls()) return;
    if (!native) presentation.resetInput('ifc');
    presentation.setBusy('ifc', false);
  });
  let feedback = '';
  try {
    showLoading('正在加载 3D 引擎...');
    const [
      { getViewerRuntimeWithUI },
      { ensureEngineReady, loadStandaloneIfc },
      { fitCameraToScene },
    ] = await Promise.all([
      import('../../services/presentation/viewerUIBinding.js'),
      import('../../viewer/ifcLoader.js'),
      import('../../viewer/camera.js'),
    ]);
    const runtime = await getViewerRuntimeWithUI(state, showMessage);
    if (!current()) return;
    const reader = native ? await import('../../infrastructure/native/fileReader.js') : undefined;
    await ensureEngineReady(runtime.ctx, state, runtime.modelCallbacks);
    if (!current()) return;
    const sources = attachmentSources(paths ?? [], files ?? [], reader, scope.isCurrent);
    const { loaded, failures, duplicates } = await loadAttachments(
      sources,
      loadStandaloneIfc,
      runtime.ctx,
      state,
      session,
      current,
    );
    if (!current()) return;
    feedback = attachmentFeedback(sources.length, failures, duplicates);
    if (loaded) {
      projectPresentation().hideEmptyState();
      fitCameraToScene(runtime.ctx, state.viewState);
    }
  } catch (error) {
    if (!current()) return;
    logger.error(error);
    feedback = `IFC 加载失败：${String(error)}`;
  } finally {
    releaseControls();
    if (current()) {
      if (feedback) {
        showLoading(feedback);
        scheduleHideLoading(current, 3000);
      } else hideLoading();
    }
  }
}

function attachmentFeedback(total: number, failures: string[], duplicates: number) {
  const messages = [];
  if (failures.length) messages.push(`IFC 加载失败（${failures.length}/${total}）：${failures[0]}`);
  if (duplicates) messages.push(`已跳过 ${duplicates} 个重复 IFC`);
  return messages.join('。');
}

function attachmentSources(
  paths: string[],
  files: File[],
  reader: typeof import('../../infrastructure/native/fileReader.js') | undefined,
  current: () => boolean,
) {
  return reader
    ? paths.map((path) => ({
        label: path,
        name: (path.split(/[\\/]/).pop() || 'model.ifc').replace(/\.ifc$/i, ''),
        key: path,
        read: async () => new Uint8Array(await reader.readFileBytes(path, current)),
      }))
    : files.map((file) => ({
        label: file.name,
        name: file.name.replace(/\.ifc$/i, ''),
        key: file.webkitRelativePath || file.name,
        read: async () => new Uint8Array(await file.arrayBuffer()),
      }));
}

type StandaloneLoader = typeof import('../../viewer/ifcLoader.js').loadStandaloneIfc;

async function loadAttachments(
  sources: ReturnType<typeof attachmentSources>,
  load: StandaloneLoader,
  ctx: Parameters<StandaloneLoader>[0],
  state: AppState,
  session: ProjectLoadSession,
  current: () => boolean,
) {
  let loaded = 0,
    duplicates = 0;
  const failures: string[] = [];
  for (const source of sources) {
    if (!current()) break;
    showLoading(`正在加载 ${source.label}...`);
    try {
      const outcome = await load(
        ctx,
        source.name,
        source.read,
        state,
        (progress) => {
          if (current()) showLoading(`${source.name}: ${Math.round(progress * 100)}%`);
        },
        source.key,
        session,
      );
      if (outcome === 'loaded') loaded++;
      if (outcome === 'duplicate') duplicates++;
    } catch (error) {
      if (!current()) break;
      logger.error('[IFC] 追加文件失败', source.label, error);
      failures.push(`${source.label} · ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { loaded, failures, duplicates };
}
