import { lineSwitch } from "@gim/powerline-viewer/switch";
import { drawTowerPreview } from "./ui/drawTowerPreview";
import { overviewFields } from "./ui/overviewFields";
import "./style.css";
import "maplibre-gl/dist/maplibre-gl.css";
import {
  PREVIEW_VERSION,
  type PowerlineProject,
  type BusinessObject,
} from "@gim/powerline-core";
import { MobileSessionTokens } from "./app/mobileSessionTokens";
import * as bridge from "./native/bridge";
import { MobileImportController } from "./projects/mobileImportController";
import { MobileProjectController } from "./projects/mobileProjectController";
import { MobilePluginWorkspace } from "./projects/pluginWorkspace";
import { MobileMapToolsController } from "./ui/mobileMapToolsController";
import { parseProjectHeader, type ProjectHeader } from "./core/header";
import { ParserWorker } from "./core/parser";
import { MapWorkspace, type Camera } from "./map/workspace";
import { VirtualTree } from "./ui/virtual-tree";
import { icon, esc } from "./ui/icons";

type InspectorTab = "overview" | "attributes" | "relations" | "sources";
interface UiState {
  selected?: string;
  camera?: Camera;
  expanded?: string[];
  tab?: InspectorTab;
  treeMode?: "structure" | "objects";
  filter?: string;
  treeOpen?: boolean;
  inspectorOpen?: boolean;
  inspectorExpanded?: boolean;
}
const kindNames = {
  project: "工程",
  line: "线路",
  strain: "耐张段",
  tower: "杆塔",
  span: "档",
  cross: "跨越物",
};
const host = document.querySelector<HTMLDivElement>("#app")!;
host.innerHTML = `
  <header class="app-header"><button class="brand-button" id="projects-top" aria-label="我的工程">${icon("tower", 26)}</button><div class="title-block"><h1 id="project-title">GIM浏览器</h1><span id="project-subtitle">工程地图 · 现场查看</span></div><button class="header-button" id="search-open" aria-label="搜索工程对象">${icon("search", 22)}</button><button class="header-button" id="settings-open" aria-label="地图与模型设置">${icon("settings", 22)}</button></header>
  <main class="workspace" id="workspace"><aside class="tree-panel" id="tree-panel"><div class="panel-heading"><span>工程导航</span><button class="icon-button" id="tree-close" aria-label="关闭工程树">${icon("close")}</button></div><label class="tree-search">${icon("search", 18)}<input id="tree-search" placeholder="搜索塔号、塔型、耐张段…" aria-label="搜索工程对象"></label><div id="tree-host"></div></aside>
    <section class="map-region"><div id="map-host"></div><div class="map-caption"><span class="map-chip" id="map-label">无底图工程图</span><span id="map-summary"></span></div><div class="map-toolbar"><button id="layers" aria-label="选择底图">${icon("layers", 21)}</button><button id="gps" aria-label="当前位置">${icon("locate", 21)}</button><button id="fit" aria-label="显示完整工程">${icon("range", 21)}</button><button id="map-fullscreen" aria-label="进入沉浸地图" aria-pressed="false" disabled>${icon("fullscreen", 21)}</button></div><div class="zoom-tools"><button id="zoom-in" aria-label="放大">${icon("plus", 18)}</button><button id="zoom-out" aria-label="缩小"><span class="minus"></span></button></div><section class="immersive-overview" id="immersive-overview" aria-label="所选对象概览" hidden></section><div class="map-attribution" id="fallback-attribution">工程坐标 · 无底图</div><div class="empty-welcome" id="welcome"><span class="welcome-mark">${icon("tower", 56)}</span><h2>打开本地 GIM 工程</h2><p>支持线路、变电和独立设备包。工程文件保存在本机。</p><button class="primary" id="welcome-import">${icon("plus", 20)} 导入工程</button><button class="text-button" id="welcome-projects">查看我的工程</button></div></section>
    <section class="inspector" id="inspector" aria-label="对象详情"><button class="sheet-grip" id="sheet-toggle" aria-label="展开或收起详情"><span></span></button><div class="inspector-heading" id="inspector-heading"></div><div class="inspector-tabs" role="tablist">${[
      ["overview", "概览"],
      ["attributes", "属性"],
      ["relations", "关系"],
      ["sources", "来源"],
    ]
      .map(
        ([tab, label]) =>
          `<button role="tab" data-tab="${tab}">${label}</button>`,
      )
      .join(
        "",
      )}</div><div class="inspector-content" id="inspector-content"></div></section>
  </main><nav class="bottom-nav" aria-label="主导航"><button id="nav-map" class="active">${icon("map", 22)}<span>地图</span></button><button id="nav-tree" aria-controls="tree-panel" aria-expanded="false">${icon("tree", 22)}<span>工程树</span></button><button id="nav-details" aria-controls="inspector" aria-expanded="false">${icon("info", 22)}<span>详情</span></button><button id="nav-project-data" aria-pressed="false">${icon("layers", 22)}<span>数据</span></button><button id="nav-projects">${icon("folder", 22)}<span>我的工程</span></button></nav><div id="toast" class="toast" role="status" hidden></div><div id="modal-root"></div>`;

class MobileApp {
  private readonly tokens = new MobileSessionTokens();
  private readonly parser = new ParserWorker();
  private readonly imports: MobileImportController;
  private readonly projects: MobileProjectController;
  private readonly mapTools: MobileMapToolsController;
  private pluginWorkspace = new MobilePluginWorkspace(
    host,
    () => this.runUiTask(this.showPluginManagement()),
    (error) => this.notify(String(error)),
  );
  private lineMode?: ReturnType<typeof lineSwitch>;
  private mapPaused = true;
  private project?: PowerlineProject;
  private header?: ProjectHeader;
  private headerError?: string;
  private immersive = false;
  private immersiveDismissed?: string;
  private immersiveRendered?: string;
  private windowBusy = false;
  private windowRequest = 0;
  private windowSyncTimer?: ReturnType<typeof setTimeout>;
  private objects = new Map<string, BusinessObject>();
  private selected?: string;
  private treeOpen = false;
  private inspectorOpen = false;
  private tab: InspectorTab = "overview";
  private settings: bridge.Settings = { tiandituKey: "", baseLayer: "osm" };
  private previewParser = new ParserWorker();
  private map: MapWorkspace;
  private tree: VirtualTree;
  private disposePluginPanel?: () => void;
  private toastTimer?: ReturnType<typeof setTimeout>;
  constructor() {
    this.imports = new MobileImportController({
      tokens: this.tokens,
      parser: this.parser,
      el: (id) => this.el(id),
      notify: (message) => this.notify(message),
      runUiTask: (task) => this.runUiTask(task),
      openModal: (title, content, actions) =>
        this.modal(title, content, actions),
      closeModal: () => this.closeModal(),
      bind: (id, action) => this.bind(id, action),
      cancelOpening: () => this.projects.cancelOpening(),
      openPrepared: (prepared, token, save) =>
        this.projects.openStored(prepared.meta, token, {
          cache: prepared.cache,
          save,
        }),
      activate: (project) => this.activate(project),
    });
    this.projects = new MobileProjectController({
      tokens: this.tokens,
      parser: this.parser,
      imports: this.imports,
      notify: (message) => this.notify(message),
      runUiTask: (task) => this.runUiTask(task),
      openModal: (title, content, actions) =>
        this.modal(title, content, actions),
      closeModal: () => this.closeModal(),
      bind: (id, action) => this.bind(id, action),
      showPluginManagement: () => this.showPluginManagement(),
      persist: () => this.persist(),
      activate: (project) => this.activate(project),
      clearProjectView: () => this.clearLineView(),
      currentProjectId: () => this.project?.id,
      afterNativeSourceOpen: () => this.afterNativeSourceOpen(),
    });
    this.mapTools = new MobileMapToolsController({
      getSettings: () => this.settings,
      setSettings: (settings) => {
        this.settings = settings;
      },
      map: () => this.map,
      project: () => this.project,
      timings: () => this.imports.timings,
      selectedObject: () =>
        this.selected ? this.objects.get(this.selected) : undefined,
      el: (id) => this.el(id),
      modal: (title, content, actions) => this.modal(title, content, actions),
      closeModal: () => this.closeModal(),
      bind: (id, action) => this.bind(id, action),
      notify: (message) => this.notify(message),
      runUiTask: (task) => this.runUiTask(task),
    });
    this.map = new MapWorkspace(
      this.el("map-host"),
      (id) => this.select(id),
      (message, base) => {
        this.el("map-label").textContent = message;
        this.el("fallback-attribution").hidden = base !== "canvas";
      },
      () => this.persist(),
    );
    this.tree = new VirtualTree(
      this.el("tree-host"),
      (id) => this.select(id, true),
      () => this.persist(),
    );
    this.bindWorkspaceControls();
    this.runUiTask(this.initialize());
  }
  private bindWorkspaceControls() {
    this.bind("projects-top", () =>
      this.runUiTask(this.projects.showProjects()),
    );
    this.bind("nav-projects", () =>
      this.runUiTask(this.projects.showProjects()),
    );
    this.bind("welcome-projects", () =>
      this.runUiTask(this.projects.showProjects()),
    );
    this.bind("welcome-import", () =>
      this.runUiTask(this.imports.showImport()),
    );
    this.bind("nav-tree", () => this.setTreeOpen(!this.treeOpen));
    this.bind("nav-details", () => this.setInspectorOpen(!this.inspectorOpen));
    this.bind("nav-map", () => {
      this.treeOpen = false;
      this.inspectorOpen = false;
      this.el("inspector").classList.remove("expanded");
      this.applyPanels();
    });
    this.bind("tree-close", () => this.hideTree());
    this.bind("search-open", () => {
      this.showTree();
      (this.el("tree-search") as HTMLInputElement).focus();
    });
    this.el("tree-search").addEventListener("input", (e) =>
      this.tree.search((e.target as HTMLInputElement).value),
    );
    this.bind("settings-open", () => this.mapTools.showSettings());
    this.bind("layers", () => this.mapTools.showSettings());
    this.bind("gps", () => this.runUiTask(this.mapTools.locate()));
    this.bind("map-fullscreen", () =>
      this.runUiTask(this.setImmersive(!this.immersive)),
    );
    window.addEventListener("gim-window-state", (e) =>
      this.applyWindowState((e as CustomEvent<bridge.WindowState>).detail),
    );
    for (const event of ["resize", "focus", "pageshow"])
      window.addEventListener(event, () => this.scheduleWindowSync());
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") this.scheduleWindowSync();
    });
    this.bind("fit", () => this.map.fit());
    this.bind("zoom-in", () => this.map.zoom(1));
    this.bind("zoom-out", () => this.map.zoom(-1));
    this.bind("sheet-toggle", () => {
      this.el("inspector").classList.toggle("expanded");
      this.map.refreshLayout();
      this.persist();
    });
    document.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach(
      (b) =>
        (b.onclick = () => {
          this.tab = b.dataset.tab as InspectorTab;
          this.renderInspector();
          this.persist();
        }),
    );
    this.bindLifecycle();
    (window as Window & { gimHandleBack?: () => boolean }).gimHandleBack = () =>
      this.handleBack();
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if (this.immersive) this.runUiTask(this.setImmersive(false));
        else {
          this.closeModal();
          this.hideTree();
        }
      }
    });
  }
  private bindLifecycle() {
    window.addEventListener("gim-workspace-settings", () =>
      this.mapTools.showSettings(),
    );
    window.addEventListener("beforeunload", () => this.persist());
    window.addEventListener("gim-critical-memory", () =>
      this.projects.clearRecent(),
    );
    window.addEventListener("gim-trim-render-memory", () =>
      this.projects.clearRecent(),
    );
    window.addEventListener("pagehide", () => {
      this.closePluginPanel();
      this.tokens.session.invalidate();
      this.projects.closeSourceSilently();
    });
  }
  private handleBack(): boolean {
    if (this.imports.isImporting) {
      this.runUiTask(this.imports.abortImport());
      return true;
    }
    if (this.el("modal-root").querySelector(".modal")) {
      this.closeModal();
      return true;
    }
    if (this.pluginWorkspace.back()) return true;
    if (this.projects.visible) {
      if (this.projects.handleBack()) return true;
      this.runUiTask(this.projects.showProjects());
      return true;
    }
    if (this.immersive) {
      this.runUiTask(this.setImmersive(false));
      return true;
    }
    if (this.treeOpen) {
      this.hideTree();
      return true;
    }
    if (this.el("inspector").classList.contains("expanded")) {
      this.el("inspector").classList.remove("expanded");
      this.map.refreshLayout();
      this.persist();
      return true;
    }
    if (this.inspectorOpen) {
      this.setInspectorOpen(false);
      return true;
    }
    if (this.lineMode?.back()) return true;
    this.persist();
    return false;
  }
  private runUiTask(task: Promise<unknown>): void {
    const token = this.tokens.session.current;
    task.catch((error) => {
      if (this.tokens.session.isCurrent(token)) this.notify(String(error));
    });
  }
  private el(id: string) {
    return document.getElementById(id)!;
  }
  private bind(id: string, action: () => void) {
    this.el(id).onclick = action;
  }
  private async initialize() {
    if (bridge.native) {
      try {
        this.applyWindowState(await bridge.getWindowState());
      } catch (error) {
        this.notify(`安全区初始化失败：${String(error)}`);
      }
    }
    try {
      this.settings = await bridge.getSettings();
      await bridge.saveSettings(this.settings);
      const projects = await bridge.listProjects();
      const last = localStorage.getItem("gim-mobile-last-project");
      const meta = projects.find((p) => p.id === last);
      if (meta) await this.projects.openProject(meta);
    } catch (error) {
      this.notify(`初始化失败：${String(error)}`);
    }
    this.renderInspector();
  }
  private applyWindowState(state: bridge.WindowState) {
    ++this.windowRequest;
    for (const edge of ["top", "bottom", "left", "right"] as const) {
      const raw = Number(state[edge]),
        value = Number.isFinite(raw) ? Math.max(0, raw) : 0;
      host.style.setProperty(`--safe-${edge}`, `${value}px`);
      // Android 10 WebView 74 cannot evaluate CSS min()/max() with variables.
      host.style.setProperty(`--control-${edge}`, `${Math.max(12, value)}px`);
      host.style.setProperty(`--dialog-${edge}`, `${Math.max(18, value)}px`);
    }
    this.applyImmersive(state.immersive);
  }
  private scheduleWindowSync() {
    if (!bridge.native) return;
    clearTimeout(this.windowSyncTimer);
    this.windowSyncTimer = setTimeout(
      () => this.runUiTask(this.syncWindowState()),
      200,
    );
  }
  private async syncWindowState() {
    if (this.windowBusy || document.visibilityState !== "visible") return;
    const request = ++this.windowRequest;
    try {
      const state = await bridge.getWindowState();
      if (request === this.windowRequest && !this.windowBusy)
        this.applyWindowState(state);
    } catch {
      /* Keep the last known safe area; the next native event or foreground transition retries. */
    }
  }
  private applyImmersive(enabled: boolean) {
    const wasImmersive = this.immersive;
    this.immersive = enabled && Boolean(this.project);
    if (this.immersive && !wasImmersive) {
      this.immersiveDismissed = undefined;
      this.tokens.preview.begin();
      this.previewParser.cancel();
    }
    host.classList.toggle("immersive-map", this.immersive);
    const button = this.el("map-fullscreen");
    button.setAttribute("aria-pressed", String(this.immersive));
    button.setAttribute(
      "aria-label",
      this.immersive ? "退出沉浸地图" : "进入沉浸地图",
    );
    button.innerHTML = icon(
      this.immersive ? "fullscreenExit" : "fullscreen",
      21,
    );
    this.el("tree-panel").setAttribute(
      "aria-hidden",
      String(this.immersive || !this.treeOpen),
    );
    this.el("inspector").setAttribute(
      "aria-hidden",
      String(this.immersive || !this.inspectorOpen),
    );
    this.renderImmersiveOverview();
    if (wasImmersive && !this.immersive) this.renderInspector();
    this.map.refreshLayout();
  }
  private async setImmersive(enabled: boolean) {
    if (this.windowBusy || (enabled && !this.project)) return;
    this.windowBusy = true;
    const request = ++this.windowRequest;
    try {
      if (bridge.native) {
        const state = await bridge.setImmersive(enabled);
        if (request === this.windowRequest) this.applyWindowState(state);
      } else this.applyImmersive(enabled);
    } catch (error) {
      this.notify(`全屏切换失败：${String(error)}`);
    } finally {
      this.windowBusy = false;
      this.scheduleWindowSync();
    }
  }
  private headerContent() {
    if (!this.header)
      return `<p class="source-note">${esc(this.headerError ?? "正在读取 GIM 头部…")}</p>`;
    return `<section class="project-header-metadata"><h3>GIM 头部元信息</h3><p class="source-note">${esc(this.header.magic)} · ${esc(this.header.layout)}。单位字段未声明角色，保留原值。</p>${this.header.fields.map((f) => `<div class="attribute-row"><span>${esc(f.label)}</span><strong>${esc(f.value)}</strong><small>GIM 头部 · 字节 ${f.offset}–${f.offset + f.length} · ${esc(f.encoding)}</small></div>`).join("")}</section>`;
  }
  private notify(message: string) {
    clearTimeout(this.toastTimer);
    this.el("toast").textContent = message;
    this.el("toast").hidden = false;
    this.toastTimer = setTimeout(() => {
      this.el("toast").hidden = true;
    }, 6000);
  }
  private applyPanels(persist = true) {
    this.el("workspace").classList.toggle("tree-open", this.treeOpen);
    this.el("workspace").classList.toggle("inspector-open", this.inspectorOpen);
    this.el("tree-panel").classList.toggle("visible", this.treeOpen);
    this.el("tree-panel").setAttribute("aria-hidden", String(!this.treeOpen));
    this.el("inspector").setAttribute(
      "aria-hidden",
      String(!this.inspectorOpen),
    );
    for (const [id, open] of [
      ["nav-tree", this.treeOpen],
      ["nav-details", this.inspectorOpen],
    ] as const) {
      this.el(id).classList.toggle("active", open);
      this.el(id).setAttribute("aria-expanded", String(open));
    }
    this.el("nav-map").classList.toggle(
      "active",
      !this.treeOpen && !this.inspectorOpen,
    );
    if (this.immersive) this.applyImmersive(true);
    this.map.refreshLayout();
    if (persist) this.persist();
  }
  private setTreeOpen(open: boolean) {
    this.treeOpen = open;
    this.applyPanels();
  }
  private showTree() {
    if (this.immersive) this.runUiTask(this.setImmersive(false));
    this.setTreeOpen(true);
  }
  private hideTree() {
    this.setTreeOpen(false);
  }
  private setInspectorOpen(open: boolean) {
    this.inspectorOpen = open;
    if (!open) {
      this.el("inspector").classList.remove("expanded");
      this.tokens.preview.begin();
      this.previewParser.cancel();
    }
    this.applyPanels();
    if (open) this.renderInspector();
  }
  private modal(title: string, content: string, actions = "") {
    this.closePluginPanel();
    if (this.immersive) this.runUiTask(this.setImmersive(false));
    const root = this.el("modal-root");
    root.innerHTML = `<div class="modal-scrim"><section class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="modal-heading"><h2>${esc(title)}</h2><button class="icon-button" id="modal-close" aria-label="关闭">${icon("close")}</button></div><div class="modal-body">${content}</div>${actions ? `<div class="modal-actions">${actions}</div>` : ""}</section></div>`;
    this.projects.obscure(true);
    this.bind("modal-close", () => {
      if (this.imports.isImporting) this.runUiTask(this.imports.abortImport());
      else this.closeModal();
    });
    root.querySelector(".modal-scrim")!.addEventListener("click", (e) => {
      if (e.target === e.currentTarget && !this.imports.isImporting)
        this.closeModal();
    });
    const dialog = root.querySelector<HTMLElement>(".modal")!;
    dialog.addEventListener("keydown", (e) => {
      if (e.key !== "Tab") return;
      const focus = [
        ...dialog.querySelectorAll<HTMLElement>(
          "button,input,select,[tabindex]",
        ),
      ].filter((n) => !n.hasAttribute("disabled"));
      if (!focus.length) return;
      if (e.shiftKey && document.activeElement === focus[0]) {
        e.preventDefault();
        focus[focus.length - 1].focus();
      } else if (
        !e.shiftKey &&
        document.activeElement === focus[focus.length - 1]
      ) {
        e.preventDefault();
        focus[0].focus();
      }
    });
    dialog.querySelector<HTMLElement>("button,input,select")?.focus();
  }
  private closeModal() {
    if (this.imports.isImporting) {
      this.runUiTask(this.imports.abortImport());
      return;
    }
    this.closePluginPanel();
    this.el("modal-root").innerHTML = "";
    this.projects.obscure(false);
  }
  private closePluginPanel() {
    this.disposePluginPanel?.();
    this.disposePluginPanel = undefined;
  }

  private async showPluginManagement() {
    this.modal("插件管理", '<div id="plugin-manager"></div>');
    const container = this.el("plugin-manager");
    container.closest(".modal")?.classList.add("plugin-settings-modal");
    const scope = this.projects.pluginProject;
    const [
      { mountPluginPanel },
      { DatasetHost },
      { createMobilePluginPanelAdapter },
    ] = await Promise.all([
      import("@gim/plugin-ui"),
      import("@gim/plugin-api"),
      import("./native/pluginPanel"),
    ]);
    if (!container.isConnected || scope !== this.projects.pluginProject) return;
    const adapter = createMobilePluginPanelAdapter(
      () => this.projects.pluginProject,
      new DatasetHost(),
    );
    const panel = mountPluginPanel(container, adapter, "manage", {
      onSettingsChanged: () => this.pluginWorkspace.refresh(),
    });
    const close = () => this.closeModal();
    scope?.signal.addEventListener("abort", close, { once: true });
    this.disposePluginPanel = () => {
      scope?.signal.removeEventListener("abort", close);
      panel.dispose();
    };
  }
  private clearLineView() {
    if (!this.project) return;
    this.persist();
    this.lineMode?.destroy();
    this.lineMode = undefined;
    this.project = undefined;
    this.header = undefined;
    this.selected = undefined;
    this.objects.clear();
    this.tree.clear();
    this.map.clearProject();
    this.el("workspace").classList.remove("has-project");
    this.el("project-title").textContent = "GIM浏览器";
    this.el("project-subtitle").textContent = "本地工程浏览";
    this.el("welcome").hidden = false;
    this.el("map-summary").textContent = "";
    (this.el("map-fullscreen") as HTMLButtonElement).disabled = true;
    this.renderInspector();
  }

  private afterNativeSourceOpen() {
    this.pluginWorkspace.setProject(this.projects.pluginProject);
    this.clearLineView();
    if (!this.mapPaused) {
      this.mapPaused = true;
      this.runUiTask(
        this.map.setBase({ ...this.settings, baseLayer: "canvas" }),
      );
    }
  }

  private activate(project: PowerlineProject) {
    this.persist();
    this.pluginWorkspace.setProject(this.projects.pluginProject);

    this.lineMode?.destroy();
    this.project = project;
    this.immersiveRendered = undefined;
    this.immersiveDismissed = undefined;
    this.header = undefined;
    this.headerError = undefined;
    (this.el("map-fullscreen") as HTMLButtonElement).disabled = false;
    this.readProjectHeader(project);
    this.objects = new Map(project.objects.map((o) => [o.id, o]));
    let state: UiState = {};
    try {
      state = JSON.parse(
        localStorage.getItem(`gim-mobile-ui:${project.id}`) ?? "{}",
      ) as UiState;
    } catch {
      /* damaged UI preferences do not damage project data */
    }
    this.selected =
      state.selected && this.objects.has(state.selected)
        ? state.selected
        : project.tree.objectId;
    this.tab = state.tab ?? "overview";
    this.tree.mode = state.treeMode ?? "structure";
    this.tree.filter = state.filter ?? "all";
    this.tree.setProject(project, state.expanded);
    this.tree.select(this.selected);
    this.treeOpen = state.treeOpen ?? false;
    this.inspectorOpen = state.inspectorOpen ?? false;
    this.el("inspector").classList.toggle(
      "expanded",
      this.inspectorOpen && (state.inspectorExpanded ?? false),
    );
    this.el("workspace").classList.add("has-project");
    this.applyPanels(false);
    this.map.setProject(project, state.camera);
    this.bindLineMode(project, this.selected);
    if (this.mapPaused || this.map.needsBaseRetry(this.settings)) {
      this.mapPaused = false;
      this.runUiTask(this.map.setBase(this.settings));
    }
    this.map.select(this.selected);
    this.el("project-title").textContent = project.name;
    this.el("project-subtitle").textContent =
      `${project.counts.line} 条线路 · ${project.counts.tower} 基杆塔`;
    this.el("map-summary").textContent =
      `${project.counts.tower} 塔 · ${project.counts.span} 档 · ${project.counts.cross} 跨越`;
    this.el("welcome").hidden = true;
    localStorage.setItem("gim-mobile-last-project", project.id);
    this.renderInspector();
    this.persist();
  }
  private bindLineMode(project: PowerlineProject, selected: string) {
    const region = this.el("map-host").parentElement!;
    const session = this.projects.lineSession;
    this.lineMode = lineSwitch(
      region,
      async (panel, signal, exit) => {
        const { mobileLineScene } = await import("./projects/viewer/lineScene");
        if (signal.aborted || this.project !== project) throw Error("已取消");
        return mobileLineScene(
          project,
          session,
          (id) => this.select(id),
          () => this.settings.tiandituKey,
        )(panel, signal, exit);
      },
      (active) => {
        region.classList.toggle("model-active", active);
        if (!active) this.map.refreshLayout();
        this.renderInspector();
      },
    );
    this.lineMode.focus(selected);
    const owner = this.lineMode;
    this.projects.pluginProject?.signal.addEventListener(
      "abort",
      () => owner.destroy(),
      { once: true },
    );
  }

  private readProjectHeader(project: PowerlineProject): void {
    const refresh = () => {
      if (this.objects.get(this.selected ?? "")?.kind === "project")
        this.renderInspector();
    };
    void bridge
      .readHeader(project.id)
      .then((bytes) => {
        if (this.project !== project) return;
        this.header = parseProjectHeader(bytes);
        refresh();
      })
      .catch(() => {
        if (this.project !== project) return;
        this.headerError = "GIM 头部读取失败，可重新打开工程重试";
        refresh();
      });
  }
  private persist() {
    if (!this.project) return;
    const value: UiState = {
      selected: this.selected,
      tab: this.tab,
      camera: this.map.getCamera(),
      expanded: [...this.tree.expanded],
      treeMode: this.tree.mode,
      filter: this.tree.filter,
      treeOpen: this.treeOpen,
      inspectorOpen: this.inspectorOpen,
      inspectorExpanded: this.el("inspector").classList.contains("expanded"),
    };
    localStorage.setItem(
      `gim-mobile-ui:${this.project.id}`,
      JSON.stringify(value),
    );
  }
  private select(id: string, focus = false) {
    if (!this.objects.has(id)) return;
    this.selected = id;
    this.immersiveDismissed = undefined;
    this.tree.select(id);
    this.lineMode?.focus(id);
    this.map.select(id, focus && !this.lineMode?.active);
    if (this.immersive) {
      this.renderImmersiveOverview();
      this.persist();
      return;
    }
    this.el("inspector").classList.remove("expanded");
    if (window.innerWidth < 600) this.treeOpen = false;
    this.inspectorOpen = true;
    this.applyPanels();
    this.renderInspector();
    this.persist();
  }
  private renderInspector() {
    this.renderImmersiveOverview();
    if (this.immersive) return;
    const object = this.selected ? this.objects.get(this.selected) : undefined;
    const title = this.el("inspector-heading"),
      content = this.el("inspector-content");
    if (!object || !this.project) {
      title.innerHTML =
        '<div><span class="eyebrow">工程详情</span><h2>选择地图上的对象</h2></div>';
      content.innerHTML =
        '<p class="muted">塔位、物理档与跨越物会在这里显示。</p>';
      return;
    }
    title.innerHTML = `<span class="selection-icon ${object.kind}">${icon(["tower", "span", "cross"].includes(object.kind) ? object.kind : "folder", 26)}</span><div><span class="eyebrow">${kindNames[object.kind]}${object.type ? " · " + esc(object.type) : ""}</span><h2>${esc(object.name)}</h2></div><button class="icon-button" id="focus-object" aria-label="定位到所选对象">${icon("fit", 19)}</button><button class="icon-button" id="inspector-close" aria-label="关闭详情面板">${icon("close", 19)}</button>`;
    this.bind("inspector-close", () => this.setInspectorOpen(false));
    this.bind("focus-object", () =>
      this.lineMode?.active
        ? this.lineMode.focus(object.id)
        : this.map.fit(object),
    );
    document.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((b) => {
      b.classList.toggle("active", b.dataset.tab === this.tab);
      b.setAttribute("aria-selected", String(b.dataset.tab === this.tab));
    });
    this.tokens.preview.begin();
    this.previewParser.cancel();
    if (!this.inspectorOpen) return;
    if (this.tab === "overview") this.renderOverview(object, content);
    if (this.tab === "attributes")
      content.innerHTML = `${object.kind === "project" ? this.headerContent() : ""}<div class="attribute-table">${object.attributes.map((a) => `<div class="attribute-row"><span>${esc(a.label)}</span><strong>${esc(a.value || "—")}</strong><small>${esc(a.key)} · ${esc(a.source.split("/").pop())}</small></div>`).join("")}</div>`;
    if (this.tab === "relations") this.renderRelations(object, content);
    if (this.tab === "sources") this.renderSources(object, content);
  }
  private values(values: [string, unknown][]) {
    return `<dl class="values">${values.map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${esc(value ?? "未提供")}</dd></div>`).join("")}</dl>`;
  }
  private renderImmersiveOverview() {
    const card = this.el("immersive-overview"),
      o = this.selected ? this.objects.get(this.selected) : undefined;
    card.hidden = !this.immersive || !o || o.id === this.immersiveDismissed;
    if (card.hidden || !o) return;
    if (this.immersiveRendered === o.id && card.dataset.objectId === o.id)
      return;
    this.immersiveRendered = o.id;
    card.dataset.objectId = o.id;
    card.innerHTML = `<div class="immersive-overview-heading"><span class="selection-icon ${o.kind}">${icon(["tower", "span", "cross"].includes(o.kind) ? o.kind : "folder", 22)}</span><div><span class="eyebrow">${kindNames[o.kind]} · 概览</span><h2>${esc(o.name)}</h2></div><button class="icon-button" id="immersive-overview-close" aria-label="关闭地图概览">${icon("close", 19)}</button></div><div class="immersive-overview-body">${this.values(overviewFields(o, this.objects, this.project!))}</div><button class="immersive-overview-details" id="immersive-overview-details">查看详情 ${icon("chevron", 16)}</button>`;
    this.bind("immersive-overview-close", () => {
      this.immersiveDismissed = o.id;
      this.renderImmersiveOverview();
    });
    this.bind("immersive-overview-details", () =>
      this.runUiTask(
        (async () => {
          await this.setImmersive(false);
          if (this.immersive) return;
          this.tab = "overview";
          this.setInspectorOpen(true);
        })(),
      ),
    );
  }
  private renderOverview(o: BusinessObject, content: HTMLElement) {
    const fields = overviewFields(o, this.objects, this.project!);
    const warnings = this.project!.findings.filter(
      (f) => f.objectId === o.id || o.kind === "project",
    ).slice(0, 5);
    content.innerHTML = `${o.kind === "project" ? this.headerContent() : ""}<div class="overview-grid"><div>${this.values(fields)}${o.kind === "tower" ? '<div id="tower-distance" class="distance-box"></div><button class="text-button" id="distance-refresh">' + icon("locate", 16) + " 当前位置与该塔距离</button>" : ""}</div>${o.kind === "tower" && !this.lineMode?.active ? '<section class="tower-preview"><div class="preview-title">塔形 · X/Z</div><div id="preview-host" class="preview-host"><span class="muted">' + (o.previewRef ? "读取塔形…" : "未提供 HNum 塔形") + '</span></div><button class="text-button" id="preview-reset">重置视图</button></section>' : ""}</div>${warnings.length ? `<button class="finding-strip" id="show-findings">${icon("info", 16)} ${this.project!.findings.filter((f) => f.objectId === o.id || o.kind === "project").length} 条工程诊断 · 查看详情</button>` : ""}`;
    if (o.kind === "tower") {
      this.bind("distance-refresh", () =>
        this.runUiTask(this.mapTools.locate(false)),
      );
      this.mapTools.updateDistance(o);
      if (o.previewRef && !this.lineMode?.active)
        this.runUiTask(this.loadPreview(o));
    }
    if (warnings.length) this.bind("show-findings", () => this.showFindings(o));
  }
  private renderRelations(o: BusinessObject, content: HTMLElement) {
    const related = [
      ...new Set([...o.lineIds, ...o.strainIds, ...o.relatedIds]),
    ].filter((id) => id !== o.id);
    content.innerHTML = `<div class="relation-list">${related
      .map((id) => {
        const v = this.objects.get(id);
        if (!v) return "";
        return `<button data-related="${esc(id)}">${icon(["tower", "span", "cross"].includes(v.kind) ? v.kind : "folder", 18)}<span><strong>${esc(v.name)}</strong><small>${kindNames[v.kind]}</small></span>${icon("chevron", 14)}</button>`;
      })
      .join("")}</div><div class="raw-wire-list">${(
      o.rawWireIds ?? o.relatedIds.filter((id) => id.startsWith("wire:"))
    )
      .map((id) => {
        const wire = this.project!.rawWires.find((w) => w.id === id);
        return wire
          ? `<button class="raw-wire-button" data-wire="${esc(id)}">${esc(wire.type)}${wire.jumper ? " · 同塔跳线" : ""}<small>${esc(wire.sourcePath.split("/").pop())}</small>${icon("chevron", 14)}</button>`
          : "";
      })
      .join(
        "",
      )}</div>${!related.length && !o.rawWireIds?.length ? '<p class="muted">没有可用的关联对象。</p>' : ""}`;
    content
      .querySelectorAll<HTMLButtonElement>("[data-related]")
      .forEach(
        (b) => (b.onclick = () => this.select(b.dataset.related!, true)),
      );
    content.querySelectorAll<HTMLButtonElement>("[data-wire]").forEach(
      (b) =>
        (b.onclick = () => {
          const wire = this.project!.rawWires.find(
            (w) => w.id === b.dataset.wire,
          )!;
          this.modal(
            "原始导线记录",
            `${this.values([
              ["类型", wire.type],
              ["同塔跳线", wire.jumper ? "是" : "否"],
              ["端点 0", wire.start?.join(", ")],
              ["端点 1", wire.end?.join(", ")],
            ])}<pre>${esc(wire.attributes.map((a) => `${a.label}=${a.value}`).join("\n"))}</pre>`,
          );
        }),
    );
  }
  private renderSources(o: BusinessObject, content: HTMLElement) {
    content.innerHTML = `${o.kind === "project" ? this.headerContent() : ""}<p class="source-note">仅查看与当前对象关联的来源，按需读取单个文件。</p>${o.sourceRefs
      .filter((p) => /\.(cbm|fam|dev|phm|mod)$/i.test(p))
      .map(
        (path, i) =>
          `<details class="source-entry" data-source="${i}"><summary><span>${esc(path)}</span><small>${path.split(".").pop()!.toUpperCase()}</small></summary><pre>展开后读取</pre></details>`,
      )
      .join("")}`;
    const token = this.tokens.preview.current,
      projectId = this.project!.id;
    content.querySelectorAll<HTMLDetailsElement>("[data-source]").forEach(
      (d) =>
        (d.ontoggle = () => {
          if (!d.open || d.dataset.loaded) return;
          d.dataset.loaded = "true";
          const path = o.sourceRefs.filter((p) =>
            /\.(cbm|fam|dev|phm|mod)$/i.test(p),
          )[Number(d.dataset.source)];
          d.querySelector("pre")!.textContent = "读取中…";
          void bridge
            .readSource(projectId, path)
            .then((text) => {
              if (this.tokens.preview.isCurrent(token))
                d.querySelector("pre")!.textContent = text;
            })
            .catch(() => {
              d.querySelector("pre")!.textContent = "来源读取失败";
              d.dataset.loaded = "";
            });
        }),
    );
  }
  private showFindings(object: BusinessObject) {
    const findings = this.project!.findings.filter(
      (f) => f.objectId === object.id || object.kind === "project",
    );
    this.modal(
      "工程诊断",
      `<p class="muted">局部数据问题保留原始来源，不阻断其他对象查看。</p><div class="findings">${findings.map((f) => `<div><span class="severity ${f.severity.toLowerCase()}">${esc(f.severity)}</span><p>${esc(f.message)}</p><small>${esc(f.code)}${f.source ? " · " + esc(f.source) : ""}</small></div>`).join("")}</div>`,
    );
  }
  private async loadPreview(object: BusinessObject) {
    const token = this.tokens.preview.current,
      project = this.project!;
    try {
      const key = `${project.sourceSha256}:${object.previewRef}:${PREVIEW_VERSION}`;
      let preview = await bridge.previewCache(project.id, key);
      if (!preview) {
        const text = await bridge.readSource(project.id, object.previewRef!);
        if (!this.tokens.preview.isCurrent(token)) return;
        preview = await this.previewParser.preview(text, object.previewRef!);
        await bridge.previewCache(project.id, key, preview);
      }
      if (!this.tokens.preview.isCurrent(token)) return;
      drawTowerPreview(this.el("preview-host"), preview);
    } catch {
      if (this.tokens.preview.isCurrent(token))
        this.el("preview-host").innerHTML =
          '<span class="muted">塔形暂不可用<br>可在来源页查看原始 MOD</span>';
    }
  }
}
new MobileApp();
