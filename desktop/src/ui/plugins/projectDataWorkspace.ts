import type { PluginPanel } from '@gim/plugin-ui';
import type { AppState } from '../../app/state.js';
import { reportBackgroundError } from '../../utils/backgroundErrors.js';

export function bindProjectDataWorkspace(state: AppState, native: boolean) {
  const workspace = new ProjectDataWorkspace(state, native);
  return workspace.openSettings;
}

/** The data panel lives for one desktop project, including while another tab is active. */
class ProjectDataWorkspace {
  private readonly host = document.getElementById('tab-project-data');
  private readonly tab = document.querySelector<HTMLButtonElement>('[data-tab=tab-project-data]');
  private readonly main = document.getElementById('main');
  private panel?: PluginPanel;
  private generation?: number;
  private version = 0;
  private availability = 0;
  private mounting = false;

  constructor(
    private readonly state: AppState,
    private readonly native: boolean,
  ) {
    if (!native || !this.host || !this.tab || !this.main) return;
    document.addEventListener('gim:tab-activated', (event) => this.select(event));
    state.projectSession.observeIdentity(() => this.reset());
    state.viewerCommands.addEventListener('change', () => this.refresh());
    this.refresh();
  }

  private hide(): void {
    if (!this.host || !this.tab || !this.main) return;
    this.tab.hidden = true;
    if (this.tab.classList.contains('active'))
      document.querySelector<HTMLButtonElement>('[data-tab=tab-tree]')?.click();
    this.host.hidden = true;
    this.main.removeAttribute('data-project-data');
  }

  private async mount(host: HTMLElement): Promise<void> {
    if (this.panel || this.mounting) return;
    this.mounting = true;
    const stamp = this.version;
    host.textContent = '正在读取插件…';
    try {
      const [{ mountPluginPanel }, { DatasetHost }, adapter] = await Promise.all([
        import('@gim/plugin-ui'),
        import('@gim/plugin-api'),
        import('../../services/plugins/pluginPanel.js'),
      ]);
      if (stamp !== this.version) return;
      host.textContent = '';
      const current = () => adapter.desktopPluginProject(this.state);
      this.panel = mountPluginPanel(
        host,
        adapter.createDesktopPluginPanelAdapter(current, new DatasetHost()),
        'data',
        { openSettings: this.openSettings },
      );
    } catch (error) {
      if (stamp !== this.version) return;
      host.textContent = '无法读取工程数据';
      reportBackgroundError(error);
    } finally {
      if (stamp === this.version) this.mounting = false;
    }
  }

  private select(event: Event): void {
    if (!this.host || !this.main || !this.tab) return;
    const selected =
      (event as CustomEvent<{ tabId: string }>).detail.tabId === this.host.id && !this.tab.hidden;
    this.main.toggleAttribute('data-project-data', selected);
    this.host.hidden = !selected;
    if (selected) void this.mount(this.host).catch(reportBackgroundError);
  }

  private refresh(): void {
    const { state, tab } = this;
    if (!tab || !state.projectSession.loaded || this.generation === state.projectGeneration) return;
    this.generation = state.projectGeneration;
    const check = ++this.availability;
    void import('../../services/plugins/pluginPanel.js')
      .then(async (adapter) => {
        const project = adapter.desktopPluginProject(state);
        if (!project || check !== this.availability) return;
        const available = await adapter.desktopHasDatasets(project);
        if (check !== this.availability) return;
        if (available) tab.hidden = false;
        else this.hide();
      })
      .catch(reportBackgroundError);
  }

  private reset(): void {
    this.version++;
    this.availability++;
    this.generation = undefined;
    this.mounting = false;
    this.panel?.dispose();
    this.panel = undefined;
    if (this.host) this.host.textContent = '';
    this.hide();
  }

  readonly openSettings = () => {
    if (!this.native) return;
    void import('./panelDialog.js')
      .then(({ openPluginPanel }) =>
        openPluginPanel(this.state, () => {
          this.generation = undefined;
          if (this.panel) void this.panel.refresh().catch(reportBackgroundError);
          this.refresh();
        }),
      )
      .catch(reportBackgroundError);
  };
}
