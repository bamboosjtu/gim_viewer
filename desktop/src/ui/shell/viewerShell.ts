import { validationReady, observeValidationReady } from '../../shared/validationReadiness.js';
import { toolGlyph } from '../viewerToolIcons.js';
import { logger } from '../../utils/logger.js';
import { reportBackgroundError } from '../../utils/backgroundErrors.js';
import type { AppState } from '../../app/state.js';
import { btnCacheManager, btnLoadGim, btnLoadLocal, gimFileInput } from '../dom.js';
import { isTauri } from '../../services/project/platformService.js';
import { escapeHtml } from '../../shared/html.js';
import { setSelectionStatus } from './statusBar.js';
import { bindProjectDataWorkspace } from '../plugins/projectDataWorkspace.js';
import {
  readRecentProjects,
  type ProjectCacheSummary,
} from '../../services/project/projectCacheService.js';
import { setupSelectionToolbar } from '../selectionToolbar.js';

const AUTO_OPEN_LAST_KEY = 'gim-auto-open-last';
const AUTO_SHOW_PROPS_KEY = 'gim-auto-show-props';

export function shouldAutoOpenLastProject(): boolean {
  try {
    return localStorage.getItem(AUTO_OPEN_LAST_KEY) === '1';
  } catch {
    return false;
  }
}

export function shouldAutoShowProps(): boolean {
  try {
    return localStorage.getItem(AUTO_SHOW_PROPS_KEY) !== '0';
  } catch {
    return true;
  }
}

function formatRelativeTime(ms: number): string {
  if (!ms) return '';
  const delta = Date.now() - ms;
  if (delta < 60_000) return '刚刚';
  if (delta < 3_600_000) return `${Math.floor(delta / 60_000)} 分钟前`;
  if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)} 小时前`;
  return new Date(ms).toLocaleDateString('zh-CN');
}

function writeSetting(key: string, enabled: boolean): void {
  try {
    localStorage.setItem(key, enabled ? '1' : '0');
  } catch {
    /* ignore */
  }
}

function renderRecentList(
  targets: HTMLElement[],
  projects: ProjectCacheSummary[],
  openRecentProject: (projectId: number) => Promise<void>,
  error = '',
): void {
  for (const target of targets) {
    target.replaceChildren();
    if (projects.length === 0) {
      const empty = document.createElement('div');
      empty.className = target.id === 'menu-recent-projects' ? 'menu-recent-empty' : 'recent-empty';
      empty.textContent = error || '暂无最近工程';
      target.appendChild(empty);
      continue;
    }
    for (const project of projects) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = target.id === 'menu-recent-projects' ? '' : 'recent-project';
      const typeLabel =
        project.projectType === 'transmission_line'
          ? '线路'
          : project.projectType === 'equipment'
            ? '设备'
            : project.projectType === 'substation'
              ? '变电'
              : 'GIM';
      const ago = formatRelativeTime(project.lastOpenedAt);
      const meta = ago ? `${typeLabel} · ${ago}` : typeLabel;
      if (target.id === 'menu-recent-projects') {
        button.textContent = project.name;
        button.title = project.path;
      } else {
        button.innerHTML = `<span class="name">${escapeHtml(project.name)}</span><span class="meta">${escapeHtml(meta)}</span>`;
        button.title = project.path;
      }
      button.addEventListener('click', () => {
        void openRecentProject(project.id).catch(reportBackgroundError);
      });
      target.appendChild(button);
    }
  }
}

function bindValidationCommand(state: AppState, open?: (chooseStage: boolean) => void) {
  const projectBar = document.querySelector<HTMLButtonElement>('#btn-validate-project');
  if (!projectBar) return;
  const buttons = [projectBar];
  const ribbon = document.querySelector<HTMLElement>('#selection-toolbar .viewer-tool-tabs');
  if (ribbon) {
    const group = document.createElement('div'),
      heading = document.createElement('span'),
      actions = document.createElement('div'),
      command = document.createElement('button');
    group.className = 'viewer-ribbon-group';
    group.dataset.group = 'validation';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', '校验');
    heading.className = 'viewer-group-heading';
    heading.textContent = '校验';
    actions.className = 'viewer-ribbon-actions';
    command.type = 'button';
    command.setAttribute('aria-haspopup', 'dialog');
    toolGlyph(command, 'validation', '运行校验', '校验当前工程并查看报告');
    actions.append(command);
    group.append(heading, actions);
    ribbon.append(group);
    buttons.push(command);
  }
  const refresh = () => {
    const available =
      !!open &&
      isTauri() &&
      state.currentProjectId !== null &&
      !!state.currentSourceSha256 &&
      !!state.projectSession.currentSourceMagic &&
      validationReady(state);
    for (const button of buttons) {
      button.disabled = !available;
      button.title = available ? '运行当前工程校验并查看报告' : '当前工程加载完成后可运行校验';
    }
  };
  for (const button of buttons) button.addEventListener('click', () => open?.(true));
  observeValidationReady(state, refresh);
  refresh();
}

function bindSettingsMenu(state: AppState, closeMenu: () => void) {
  document.getElementById('menu-settings')?.addEventListener('click', () => {
    closeMenu();
    void Promise.resolve(
      import('../settingsPanel.js').then(({ openSettingsPanel }) =>
        openSettingsPanel(state.currentSourceSha256, state.sourceGeometry.catalog),
      ),
    ).catch(reportBackgroundError);
  });
}

function bindPluginMenu(state: AppState, closeMenu: () => void): void {
  const native = isTauri();
  const openSettings = bindProjectDataWorkspace(state, native);
  const item = document.getElementById('menu-plugins');
  if (!item) return;
  item.hidden = !native;
  item.addEventListener('click', () => {
    closeMenu();
    openSettings();
  });
}

export function setupViewerShell(
  state: AppState,
  openRecentProject: (projectId: number) => Promise<void>,
  openValidationReport?: (chooseStage: boolean) => void,
): void {
  setupSelectionToolbar(state);
  bindValidationCommand(state, openValidationReport);
  const moreButton = document.getElementById('btn-more') as HTMLButtonElement | null;
  const menu = document.getElementById('more-menu');
  const menuRecent = document.getElementById('menu-recent-projects');
  const welcomeRecent = document.getElementById('recent-projects');
  const continueButton = document.getElementById(
    'btn-welcome-continue',
  ) as HTMLButtonElement | null;
  const welcomeOpen = document.getElementById('btn-welcome-open') as HTMLButtonElement | null;
  const autoOpenInput = document.getElementById('menu-auto-open-last') as HTMLInputElement | null;
  const autoPropsInput = document.getElementById('menu-show-props') as HTMLInputElement | null;
  let recent: ProjectCacheSummary[] = [];
  let recentRequest = 0;
  let autoOpenAttempted = false;

  const closeMenu = (): void => {
    if (!menu || !moreButton) return;
    menu.hidden = true;
    moreButton.setAttribute('aria-expanded', 'false');
  };
  const refreshRecent = async (): Promise<boolean> => {
    const request = ++recentRequest,
      result = await readRecentProjects();
    if (request !== recentRequest) return false;
    recent = result.ok ? result.value : [];
    renderRecentList(
      [menuRecent, welcomeRecent].filter((node): node is HTMLElement => !!node),
      recent,
      openRecentProject,
      result.ok ? '' : result.message,
    );
    if (continueButton) {
      continueButton.disabled = recent.length === 0;
      continueButton.title = result.ok ? (recent[0]?.path ?? '暂无最近工程') : result.message;
    }
    return true;
  };

  if (autoOpenInput) autoOpenInput.checked = shouldAutoOpenLastProject();
  if (autoPropsInput) autoPropsInput.checked = shouldAutoShowProps();
  autoOpenInput?.addEventListener('change', () => {
    writeSetting(AUTO_OPEN_LAST_KEY, autoOpenInput.checked);
  });
  autoPropsInput?.addEventListener('change', () => {
    writeSetting(AUTO_SHOW_PROPS_KEY, autoPropsInput.checked);
  });

  if (moreButton && menu) {
    moreButton.addEventListener('click', (event) => {
      event.stopPropagation();
      const opening = menu.hidden;
      menu.hidden = !opening;
      moreButton.setAttribute('aria-expanded', String(opening));
      if (opening) {
        const ifcItem = document.getElementById('menu-ifc-detail');
        if (ifcItem) ifcItem.hidden = state.currentProjectType === 'transmission_line';
        const cacheItem = document.getElementById('menu-cache');
        if (cacheItem) cacheItem.hidden = !isTauri();
        const settingsItem = document.getElementById('menu-settings');
        if (settingsItem) settingsItem.hidden = !isTauri();
        const viewItem = document.getElementById('menu-previous-view');
        if (viewItem) viewItem.hidden = !state.viewState.viewHistory?.canGoBack;
        const onlyItem = document.getElementById('menu-only-selected');
        if (onlyItem)
          onlyItem.hidden =
            (!['substation', 'equipment'].includes(state.currentProjectType ?? '') &&
              !state.ifc.loadedModels.size) ||
            !state.selection.selectionRequest?.target ||
            state.selection.onlySelected ||
            !state.selection.canIsolateSelection;
        const allItem = document.getElementById('menu-show-all');
        if (allItem)
          allItem.hidden =
            (!['substation', 'equipment'].includes(state.currentProjectType ?? '') &&
              !state.ifc.loadedModels.size) ||
            (!state.selection.onlySelected && !state.viewerCommands.snapshot.hasMask);
        const overviewItem = document.getElementById('menu-station-overview');
        if (overviewItem)
          overviewItem.hidden =
            !['substation', 'equipment'].includes(state.currentProjectType ?? '') ||
            !state.viewState.stationOverview;
        void Promise.resolve(refreshRecent()).catch(reportBackgroundError);
      }
    });
    menu.addEventListener('click', (event) => event.stopPropagation());
    document.addEventListener('click', closeMenu);
  }

  document.getElementById('menu-validation-report')?.addEventListener('click', () => {
    closeMenu();
    openValidationReport?.(false);
  });
  document.getElementById('menu-attach-ifc')?.addEventListener('click', () => {
    closeMenu();
    btnLoadLocal.click();
  });
  document.getElementById('menu-cache')?.addEventListener('click', () => {
    closeMenu();
    btnCacheManager.click();
  });
  document.getElementById('menu-ifc-detail')?.addEventListener('click', () => {
    closeMenu();
    void Promise.resolve(
      import('../ifcDetailPanel.js').then(({ openIfcDetailPanel }) => openIfcDetailPanel()),
    ).catch(reportBackgroundError);
  });
  bindSettingsMenu(state, closeMenu);
  bindPluginMenu(state, closeMenu);
  document.getElementById('menu-previous-view')?.addEventListener('click', () => {
    closeMenu();
    const session = state.captureProjectSession();
    const selection = state.selection.selectionRequest;
    void Promise.resolve(
      state.viewState.viewHistory?.back().catch((error) => {
        if (!state.isCurrentSession(session) || state.selection.selectionRequest !== selection)
          return;
        logger.warn('[View history]', error);
        setSelectionStatus('暂时无法恢复上一视角，请重试。');
      }),
    ).catch(reportBackgroundError);
  });
  document.getElementById('menu-only-selected')?.addEventListener('click', () => {
    closeMenu();
    if (state.viewerCommands.execute) state.viewerCommands.dispatch({ kind: 'isolate' });
    else state.selection.setOnlySelected(true);
  });
  document.getElementById('menu-show-all')?.addEventListener('click', () => {
    closeMenu();
    if (state.viewerCommands.execute) state.viewerCommands.dispatch({ kind: 'restore' });
    else state.selection.setOnlySelected(false);
  });
  document.getElementById('menu-station-overview')?.addEventListener('click', () => {
    closeMenu();
    state.viewState.stationOverview?.();
  });
  welcomeOpen?.addEventListener('click', () => btnLoadGim.click());
  continueButton?.addEventListener('click', () => {
    void refreshRecent()
      .then(async (applied) => {
        if (!applied) return;
        const first = recent[0];
        if (first) await openRecentProject(first.id);
      })
      .catch(reportBackgroundError);
  });

  // 打开/关闭工程后刷新“最近工程”，避免欢迎页与“继续上次工程”停留在启动时的旧顺序。
  window.addEventListener('gim:recent-projects-changed', () => {
    void Promise.resolve(refreshRecent()).catch(reportBackgroundError);
  });
  window.addEventListener('gim:project-closed', () => {
    void Promise.resolve(refreshRecent()).catch(reportBackgroundError);
  });

  // Browser drop: a File has no persistent path, but the one-shot input path
  // already owns browser-mode opening. Desktop drag-drop is intentionally not
  // wired because arbitrary page-provided paths are outside the file grant.
  if (!isTauri()) {
    const viewport = document.getElementById('viewport');
    viewport?.addEventListener('dragover', (event) => {
      event.preventDefault();
    });
    viewport?.addEventListener('drop', (event) => {
      event.preventDefault();
      const file = Array.from(event.dataTransfer?.files ?? []).find((item) =>
        /\.gim$/i.test(item.name),
      );
      if (!file) return;
      const transfer = new DataTransfer();
      transfer.items.add(file);
      gimFileInput.files = transfer.files;
      gimFileInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }

  void refreshRecent()
    .then(async (applied) => {
      if (!applied || !shouldAutoOpenLastProject() || autoOpenAttempted) return;
      autoOpenAttempted = true;
      const first = recent.find((project) => project.parserVersion);
      if (first && state.currentProjectType == null) await openRecentProject(first.id);
    })
    .catch(reportBackgroundError);
}
