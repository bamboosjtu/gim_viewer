import type { PluginPanel } from "@gim/plugin-ui";
import type { HostedPluginProject } from "./projectHost";
import "./pluginWorkspace.css";

const dataButton =
  "#nav-project-data,[data-sem-action=project-data],[data-source-project-data]";
const workspaceButton =
  ".bottom-nav button,.sem-nav button,[data-source-project-data]";

/** Holds one query view for the lifetime of the active source. */
export class MobilePluginWorkspace {
  private project: HostedPluginProject | null = null;
  private pane?: HTMLElement;
  private panel?: PluginPanel;
  private version = 0;
  private readonly release = () => this.setProject(null);

  constructor(
    private readonly host: HTMLElement,
    private readonly openSettings: () => void,
    private readonly reportError: (error: unknown) => void,
  ) {
    host.addEventListener("click", (event) => {
      const button = (event.target as Element).closest(workspaceButton);
      if (!button) return;
      if (button.matches(dataButton)) this.show();
      else this.setVisible(false);
    });
  }

  setProject(project: HostedPluginProject | null): void {
    if (project === this.project) return;
    this.project?.signal.removeEventListener("abort", this.release);
    this.project = project;
    project?.signal.addEventListener("abort", this.release, { once: true });
    this.drop();
    this.available(false);
    this.refresh();
  }

  refresh(): void {
    const project = this.project;
    if (!project || project.signal.aborted) return;
    const version = ++this.version;
    if (this.panel) void this.panel.refresh().catch(this.reportError);
    void import("../native/pluginPanel")
      .then(({ mobileHasProjectDatasets }) => mobileHasProjectDatasets(project))
      .then((available) => {
        if (version !== this.version) return;
        this.available(available);
        if (!available) this.drop();
        else if (this.pane && !this.panel)
          this.mount(this.pane, project, version);
      })
      .catch(this.reportError);
  }

  back(): boolean {
    if (!this.pane || this.pane.hidden) return false;
    if (!this.panel?.closeDetail()) this.setVisible(false);
    return true;
  }

  private available(available: boolean): void {
    for (const button of this.host.querySelectorAll<HTMLButtonElement>(
      dataButton,
    ))
      button.hidden = !available;
  }

  private show(): void {
    const { project } = this;
    if (!project || project.signal.aborted) return;
    if (!this.pane) {
      const body =
        this.host.querySelector(
          ".mobile-source-view .sem-body, .mobile-source-view .source-columns",
        ) ?? this.host.querySelector("#workspace");
      if (!body) return;
      const pane = document.createElement("section");
      pane.className = "mobile-project-data";
      pane.setAttribute("aria-label", "工程数据");
      pane.textContent = "正在读取插件…";
      body.append(pane);
      this.pane = pane;
      this.mount(pane, project, this.version);
    }
    this.setVisible(true);
  }

  private mount(
    pane: HTMLElement,
    project: HostedPluginProject,
    version: number,
  ): void {
    void Promise.all([
      import("@gim/plugin-ui"),
      import("@gim/plugin-api"),
      import("../native/pluginPanel"),
    ])
      .then(
        ([
          { mountPluginPanel },
          { DatasetHost },
          { createMobilePluginPanelAdapter },
        ]) => {
          if (
            version !== this.version ||
            pane !== this.pane ||
            project.signal.aborted ||
            this.panel
          )
            return;
          pane.textContent = "";
          let listScroll = 0;
          this.panel = mountPluginPanel(
            pane,
            createMobilePluginPanelAdapter(
              () => this.project,
              new DatasetHost(),
            ),
            "data",
            {
              openSettings: this.openSettings,
              onDetailChanged(open) {
                if (open) {
                  listScroll = pane.scrollTop;
                  pane.scrollTop = 0;
                } else pane.scrollTop = listScroll;
              },
            },
          );
        },
      )
      .catch((error: unknown) => {
        if (pane !== this.pane) return;
        pane.textContent = "无法读取工程数据";
        this.reportError(error);
      });
  }

  private setVisible(visible: boolean): void {
    if (!this.pane) return;
    this.pane.hidden = !visible;
    this.pane.parentElement?.toggleAttribute("data-has-visible-data", visible);
    this.host.toggleAttribute("data-project-data-active", visible);
    for (const button of this.host.querySelectorAll(dataButton)) {
      button.setAttribute("aria-pressed", String(visible));
      if (visible) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    }
  }

  private drop(): void {
    ++this.version;
    this.setVisible(false);
    this.panel?.dispose();
    this.panel = undefined;
    this.pane?.remove();
    this.pane = undefined;
  }
}
