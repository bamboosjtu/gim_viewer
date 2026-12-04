import type { AppState } from '../../app/state.js';
import { reportBackgroundError } from '../../utils/backgroundErrors.js';

let active: HTMLElement | null = null;

/** Mount the shared plugin panel in a desktop modal. */
export function openPluginPanel(state: AppState, mode: 'manage' | 'data' = 'manage'): void {
  active?.remove();
  const modal = document.createElement('div');
  modal.id = 'plugin-modal';
  modal.className = 'cache-modal';
  modal.innerHTML = `
    <div class="cache-dialog plugin-dialog" role="dialog" aria-modal="true" aria-label="插件">
      <div class="cache-head">
        <div>
          <h2>${mode === 'manage' ? '插件管理' : '工程数据'}</h2>
          <div class="cache-sub">本地安装；账号与工程绑定仅保存在本机</div>
        </div>
        <button id="plugin-close" class="cache-close" aria-label="关闭">×</button>
      </div>
      <div class="cache-body"><div id="plugin-manager"></div></div>
    </div>`;
  document.body.append(modal);
  active = modal;
  let dispose: (() => void) | undefined;
  const close = () => {
    dispose?.();
    dispose = undefined;
    modal.remove();
    if (active === modal) active = null;
  };
  modal.querySelector('#plugin-close')?.addEventListener('click', close);
  modal.addEventListener('click', (event) => {
    if (event.target === modal) close();
  });
  const key = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    }
  };
  document.addEventListener('keydown', key, { once: true });
  void Promise.all([
    import('@gim/plugin-ui'),
    import('@gim/plugin-api'),
    import('../../services/plugins/pluginPanel.js'),
  ])
    .then(
      ([
        { mountPluginPanel },
        { DatasetHost },
        { createDesktopPluginPanelAdapter, desktopPluginProject },
      ]) => {
        const container = modal.querySelector<HTMLElement>('#plugin-manager');
        if (!container || !modal.isConnected) return;
        const adapter = createDesktopPluginPanelAdapter(
          () => desktopPluginProject(state),
          new DatasetHost(),
        );
        const panel = mountPluginPanel(container, adapter, mode);
        dispose = () => panel.dispose();
      },
    )
    .catch((error) => {
      close();
      reportBackgroundError(error);
    });
}
