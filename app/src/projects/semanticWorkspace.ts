import type { ProjectMeta } from "@gim/contracts-native";
import { SceneRecovery } from "./sceneRecovery";
import {
  beginStationColors,
  savedStationColorMode,
} from "@gim/gim-primitives/geometry/stationPalette.js";
import type { MobileSourceSession } from "../native/projectSource";
import { icon } from "../ui/icons";
import { openSemanticModel } from "./semantic/client";
import type { MobilePhysicalPlan } from "./semantic/scenePlan";
import type { Detail, View } from "./semantic/modelTypes";
import type { MobileScene } from "./viewer/mobileScene";
import { showInspector, tabs, type Tab } from "./semanticInspector";
import { readLayout, saveLayout, type Selected } from "./semanticLayout";
import { SemanticTree } from "./semanticTree";
import {
  mountSourceDirectory,
  previewSourceEntry,
  type SourceInspection,
} from "./sourceWorkspace";
import "./semanticWorkspace.css";

type SemanticModel = Awaited<ReturnType<typeof openSemanticModel>["ready"]>;
const viewLabels: Record<View, string> = {
  inventory: "清册",
  composition: "工程",
  source: "来源",
  assembly: "装配",
};
const countLabels: Record<string, string> = {
  entries: "来源条目",
  entities: "工程实体",
  sources: "来源记录",
  ifcModels: "IFC 模型",
  ifcObjects: "IFC 对象",
  pending: "待归实体",
  occurrences: "装配实例",
  devDocuments: "DEV 来源",
};

function action(name: string, label: string, glyph?: string, compact = false) {
  return `<button type="button" data-sem-action="${name}" aria-label="${label}" title="${label}">${glyph ? icon(glyph, 20) : ""}${compact ? "" : `<span>${label}</span>`}</button>`;
}

function shell(device: boolean, views: View[]) {
  const el = document.createElement("section");
  el.className = "semantic-workspace";
  el.innerHTML = `<header class="sem-header">${action("projects", "我的工程", "folder", true)}<div><h1></h1><small>${device ? "独立设备" : "变电工程"}</small></div>${action("search", "搜索对象", "search", true)}${action("files", "原始目录", "layers", true)}${action("settings", "地图与模型设置", "settings", true)}</header>
  <main class="sem-body"><aside class="sem-tree"><div class="sem-heading"><strong>${device ? "装配树" : "工程树"}</strong>${action("close-tree", "收起工程树", "close", true)}</div>
    <div class="sem-views">${views.length > 1 ? views.map((view) => `<button type="button" data-sem-view="${view}">${viewLabels[view]}</button>`).join("") : ""}</div>
    <input type="search" aria-label="搜索对象" placeholder="搜索名称或对象"><div class="sem-tree-list" role="tree" aria-label="工程对象"></div></aside>
    <section class="semantic-viewport" aria-label="工程浏览"><div class="sem-dashboard"><h2>工程概览</h2><p class="sem-status" role="status">正在读取工程语义…</p><dl class="sem-counts"></dl><details class="sem-diagnostics" hidden><summary>来源诊断</summary><ul></ul></details>
    <div class="sem-overview-actions">${action("browse", device ? "浏览装配树" : "浏览清册", "tree")}${action("files", "原始目录", "folder")}</div></div></section>
    <aside class="sem-inspector">${action("resize-sheet", "展开或收起详情")}<div class="sem-heading"><h2>对象详情</h2>${action("close-details", "关闭详情", "close", true)}</div>
    <div class="sem-tabs">${tabs.map((tab) => `<button type="button" data-sem-tab="${tab}">${tab}</button>`).join("")}</div><div class="sem-inspector-content"></div></aside>
    </main><nav class="sem-nav" aria-label="主导航">${action("overview", "工程", "layers")}${action("tree", "工程树", "tree")}${action("details", "详情", "info")}<button type="button" data-sem-action="project-data" aria-pressed="false">${icon("layers", 20)}<span>数据</span></button>${action("projects", "我的工程", "folder")}</nav>`;
  return el;
}

class SemanticWorkspace {
  readonly root: HTMLElement;
  private tree: SemanticTree;
  private readonly state;
  private readonly byPath;
  private readonly device;
  private model?: SemanticModel;
  private closeSemantic?: () => Promise<void>;
  private geometry?: MobileScene;
  private recovery: SceneRecovery;
  private detail?: Detail;
  private selectionRequest = 0;
  private tabRequest = 0;
  private closed = false;
  private closing?: Promise<void>;
  private closeCatalog?: () => void;
  constructor(
    private meta: ProjectMeta,
    private session: MobileSourceSession,
    private inspection: SourceInspection,
    private signal: AbortSignal,
    private projects: () => void,
  ) {
    this.device = inspection.kind === "equipment";
    this.recovery = new SceneRecovery(session.sourceSha256);
    const views: View[] = this.device
      ? ["assembly"]
      : ["inventory", "composition", "source"];
    this.state = readLayout(session.sourceSha256, this.device);
    this.byPath = new Map(
      inspection.entries.map((entry) => [entry.path, entry]),
    );
    this.root = shell(this.device, views);
    beginStationColors(savedStationColorMode());
    this.find("h1").textContent = meta.name;
    this.tree = new SemanticTree(
      this.find(".sem-tree-list"),
      this.state.view,
      this.state.expansions,
      (view, row) => {
        this.select({ view, ...row }, true).catch(this.reportError);
      },
      () => this.persist(),
      this.reportError,
    );
    const search = this.find<HTMLInputElement>("input[type=search]");
    search.oninput = () => this.tree.search(search.value);
    this.root.onclick = (e) => this.click(e);
    this.root.addEventListener("gim-workspace-back", (e) => {
      if (this.back()) e.preventDefault();
    });
    this.root.addEventListener("gim-workspace-pick", (e) => {
      const selected = (e as CustomEvent<Selected>).detail;
      if (selected?.key && views.includes(selected.view))
        this.select(selected, true).catch(this.reportError);
    });
    signal.addEventListener("abort", this.dispose, { once: true });
    this.installSheetGesture();
    this.layout();
    this.renderDetails();
  }
  private find<T extends HTMLElement = HTMLElement>(s: string) {
    return this.root.querySelector<T>(s)!;
  }
  private persist() {
    saveLayout(this.session.sourceSha256, this.state);
  }
  private layout() {
    this.root.classList.toggle("sem-tree-open", this.state.tree);
    this.root.classList.toggle("sem-details-open", this.state.inspector);
    this.root.classList.toggle("sem-sheet-expanded", this.state.expanded);
    for (const b of this.root.querySelectorAll<HTMLElement>("[data-sem-view]"))
      b.setAttribute(
        "aria-pressed",
        String(b.dataset.semView === this.state.view),
      );
    const flags: Record<string, boolean> = {
      tree: this.state.tree,
      details: this.state.inspector,
      overview: !this.state.tree && !this.state.inspector,
    };
    for (const b of this.root.querySelectorAll<HTMLElement>(
      ".sem-nav [data-sem-action]",
    )) {
      const key = b.dataset.semAction!;
      if (key in flags) b.setAttribute("aria-pressed", String(flags[key]));
    }
  }
  private changeView(view: View) {
    this.state.view = view;
    this.find<HTMLInputElement>("input[type=search]").value = "";
    this.tree.show(view);
    this.state.tree = true;
    this.layout();
    this.persist();
  }
  private click(e: MouseEvent) {
    const t = (e.target as Element).closest<HTMLElement>("button");
    if (!t) return;
    if (t.dataset.semView) {
      this.changeView(t.dataset.semView as View);
      return;
    }
    if (t.dataset.semTab) {
      this.state.tab = t.dataset.semTab as Tab;
      this.renderDetails();
      this.persist();
      return;
    }
    if (t.dataset.semAction === "refine") {
      if (!this.geometry?.refine())
        this.find(".sem-status").textContent =
          "请在工程树或模型中选择一个有独立几何来源的对象。";
      this.renderDetails();
      return;
    }
    this.performAction(t.dataset.semAction);
  }
  private performAction(action: string | undefined) {
    switch (action) {
      case "settings":
        this.root.dispatchEvent(
          new Event("gim-workspace-settings", { bubbles: true }),
        );
        return;
      case "projects":
        this.projects();
        return;
      case "files":
        this.openFiles();
        return;
      case "search":
        this.state.tree = true;
        this.layout();
        this.find<HTMLInputElement>("input[type=search]").focus();
        break;
      case "tree":
        this.state.tree = !this.state.tree;
        break;
      case "browse":
        this.changeView(this.device ? "assembly" : "inventory");
        return;
      case "close-tree":
        this.state.tree = false;
        break;
      case "details":
        this.state.inspector = !this.state.inspector;
        break;
      case "close-details":
        this.state.inspector = false;
        break;
      case "resize-sheet":
        this.state.expanded = !this.state.expanded;
        break;
      case "overview":
        this.state.tree = false;
        this.state.inspector = false;
        this.geometry?.show();
        break;
      default:
        return;
    }
    this.layout();
    this.persist();
  }
  private installSheetGesture() {
    const handle = this.find("[data-sem-action=resize-sheet]");
    let y: number | undefined;
    handle.onpointerdown = (e) => {
      y = e.clientY;
      handle.setPointerCapture(e.pointerId);
    };
    handle.onpointercancel = () => {
      y = undefined;
    };
    handle.onpointerup = (e) => {
      if (y !== undefined && Math.abs(e.clientY - y) > 18) {
        this.state.expanded = e.clientY < y;
        handle.addEventListener("click", (event) => event.stopPropagation(), {
          capture: true,
          once: true,
        });
        this.layout();
        this.persist();
      }
      y = undefined;
    };
  }
  private back() {
    if (this.closeCatalog) {
      this.closeCatalog();
      return true;
    }
    if (this.state.tree) this.state.tree = false;
    else if (this.state.inspector && this.state.expanded)
      this.state.expanded = false;
    else if (this.state.inspector) this.state.inspector = false;
    else return false;
    this.layout();
    this.persist();
    return true;
  }
  private openFiles() {
    if (this.closeCatalog) return;
    const overlay = document.createElement("section");
    overlay.className = "sem-file-overlay";
    this.root.append(overlay);
    const close = () => {
      view.dispose();
      overlay.remove();
      this.closeCatalog = undefined;
    };
    const view = mountSourceDirectory(
      overlay,
      this.meta,
      this.session,
      this.inspection,
      this.signal,
      close,
      "返回工程",
    );
    this.closeCatalog = close;
  }
  readonly reportError = (error: unknown) => {
    if (!this.closed) this.find(".sem-status").textContent = String(error);
  };
  async start() {
    const recovery = this.recovery.notice();
    let geometryOpening: Promise<void> | undefined;
    let physical = this.inspection.physical;
    try {
      if (!recovery && physical) geometryOpening = this.mountGeometry(physical);
      const connection = openSemanticModel(
        this.session,
        this.inspection,
        this.signal,
        (plan) => {
          physical = plan;
          if (
            !this.closed &&
            !recovery &&
            (plan.roots.length || plan.ifcPaths.length)
          )
            geometryOpening ??= this.mountGeometry(plan);
        },
        () => {
          if (
            !this.closed &&
            physical &&
            physical.roots.length + physical.ifcPaths.length <= 8192
          )
            this.inspection.physical = physical;
        },
      );
      this.closeSemantic = connection.dispose;
      const model = await connection.ready;
      if (this.closed) return;
      this.model = model;
      this.tree.connect(model);
      this.showSummary(model);
      if (this.state.selected)
        this.select(this.state.selected, false).catch(this.reportError);
      if (recovery) this.offerGeometry(recovery);
      else if (geometryOpening) {
        await geometryOpening;
        const geometry = this.geometry;
        if (!this.closed && geometry) await this.bindScene(model, geometry);
      } else await this.startGeometry(model);
    } catch (error) {
      await geometryOpening;
      if (!this.closed) {
        this.geometry?.semanticSettled();
        this.find(".sem-status").textContent =
          "语义读取失败，可在原始目录查阅来源。" + String(error);
      }
    }
  }
  private async bindScene(model: SemanticModel, geometry: MobileScene) {
    try {
      const bindings = await model.sceneBindings();
      if (this.geometry === geometry && !this.closed)
        geometry.bindSemantics(bindings, this.state.selected);
    } catch (error) {
      if (this.geometry !== geometry || this.closed) return;
      geometry.semanticSettled();
      this.root.dataset.geometryBindingError = String(error);
    }
  }
  private showSummary(model: SemanticModel) {
    const { counts, diagnostics, partial } = model.summary;
    this.find(".sem-status").textContent =
      this.root.dataset.geometryFallback ??
      (partial ? "工程数据已读取，部分来源有缺口" : "工程数据已就绪");
    const list = this.find(".sem-counts");
    for (const [k, v] of Object.entries(counts)) {
      if (!countLabels[k]) continue;
      const box = document.createElement("div"),
        label = document.createElement("dt"),
        number = document.createElement("dd");
      label.textContent = countLabels[k];
      number.textContent = String(v);
      box.append(label, number);
      list.append(box);
    }
    if (diagnostics.length) {
      this.find(".sem-diagnostics").hidden = false;
      const dst = this.find(".sem-diagnostics ul");
      for (const d of diagnostics.slice(0, 12)) {
        const li = document.createElement("li");
        li.textContent = d;
        dst.append(li);
      }
    }
  }
  private async startGeometry(model: SemanticModel) {
    try {
      const plan = await model.scene();
      await this.mountGeometry(plan);
      if (!this.closed) this.geometry?.bindSemantics(plan, this.state.selected);
    } catch (error) {
      if (!this.closed)
        this.offerGeometry("三维暂不可用，可继续查阅资料。" + String(error));
    }
  }
  private async mountGeometry(plan: MobilePhysicalPlan) {
    try {
      await this.closing;
      if (this.closed || (!plan.roots.length && !plan.ifcPaths.length)) return;
      const { MobileScene } = await import("./viewer/mobileScene");
      if (this.closed) return;
      this.recovery.mark("loading");
      delete this.root.dataset.geometryFallback;
      this.geometry = new MobileScene(
        this.root,
        plan,
        this.session,
        this.inspection.entries,
        this.recovery,
        () =>
          this.offerGeometry(
            "图形上下文中断或系统内存不足，已释放三维场景。可继续查阅工程树、属性及原始来源。",
          ),
      );
      this.renderDetails();
      const title = this.find(".sem-nav [data-sem-action=overview] span");
      title.textContent = "模型";
      title.parentElement?.setAttribute("aria-label", "模型");
    } catch (error) {
      if (!this.closed)
        this.offerGeometry("三维暂不可用，可继续查阅资料。" + String(error));
    }
  }
  private offerGeometry(reason: string) {
    this.root.dataset.geometryFallback = reason;
    this.closing = this.geometry?.dispose() ?? this.closing;
    this.geometry = undefined;
    this.find(".sem-status").textContent = reason;
    const actions = this.find(".sem-overview-actions");
    if (actions.querySelector(".sem-retry-geometry")) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "sem-retry-geometry";
    button.textContent = "重新加载三维";
    button.onclick = () => {
      if (!this.model) return;
      button.remove();
      this.startGeometry(this.model).catch(this.reportError);
    };
    actions.append(button);
  }
  private async select(row: Selected, open: boolean) {
    if (!this.model || this.closed) return;
    const id = ++this.selectionRequest;
    if (this.state.view !== row.view) this.changeView(row.view);
    this.state.selected = {
      view: row.view,
      key: row.key,
      title: row.title,
      sourceId: row.sourceId,
      entityId: row.entityId,
    };
    if (open) {
      this.state.inspector = true;
      if (innerWidth < 600) this.state.tree = false;
    }
    this.detail = undefined;
    this.geometry?.select(this.state.selected);
    this.layout();
    this.renderDetails();
    this.persist();
    this.tree.reveal(row.view, row.key).catch(this.reportError);
    try {
      const detail = await this.model.detail(row.view, row.key);
      if (this.closed || id !== this.selectionRequest) return;
      this.detail = detail;
      this.root.dispatchEvent(
        new CustomEvent("gim-workspace-selected", {
          detail: { ...this.state.selected, detail },
        }),
      );
      this.renderDetails();
    } catch (error) {
      if (!this.closed && id === this.selectionRequest)
        this.find(".sem-inspector-content").textContent =
          "详情读取失败：" + String(error);
    }
  }
  private renderDetails() {
    const selection = this.state.selected,
      request = ++this.tabRequest;
    this.find(".sem-inspector h2").textContent =
      this.detail?.title ?? selection?.title ?? "对象详情";
    for (const b of this.root.querySelectorAll<HTMLElement>("[data-sem-tab]"))
      b.setAttribute(
        "aria-pressed",
        String(this.state.tab === b.dataset.semTab),
      );
    const body = this.find(".sem-inspector-content");
    if (!selection || !this.detail) {
      body.textContent = selection
        ? "正在读取对象…"
        : "从工程树选择要查看的对象";
      return;
    }
    showInspector(
      body,
      this.state.tab,
      selection.view,
      this.detail,
      async (path) => {
        const entry = this.byPath.get(path);
        if (!entry) throw Error("来源条目缺失：" + path);
        return previewSourceEntry(entry, this.session);
      },
      (view, key, title) => {
        this.select({ view, key, title }, true).catch(this.reportError);
      },
      () => !this.closed && request === this.tabRequest,
    );
    if (this.geometry) {
      const fine = document.createElement("button");
      fine.type = "button";
      fine.className = "sem-fine-action";
      fine.dataset.semAction = "refine";
      fine.textContent = this.geometry.isFineSelected
        ? "返回自动 L0/L1"
        : "查看精细模型 L2";
      body.prepend(fine);
    }
  }
  dispose = () => {
    if (this.closed) return this.closing;
    this.closed = true;
    this.selectionRequest++;
    this.tabRequest++;
    this.signal.removeEventListener("abort", this.dispose);
    this.closeCatalog?.();
    this.tree.dispose();
    this.closing = this.geometry?.dispose() ?? this.closing;
    const drain = this.closeSemantic?.();
    this.root.remove();
    return (this.closing = Promise.all([this.closing, drain]).then(() => {}));
  };
}

export function mountSemanticWorkspace(
  container: HTMLElement,
  meta: ProjectMeta,
  session: MobileSourceSession,
  inspection: SourceInspection,
  signal: AbortSignal,
  projects: () => void,
) {
  const workspace = new SemanticWorkspace(
    meta,
    session,
    inspection,
    signal,
    projects,
  );
  container.append(workspace.root);
  workspace.start().catch(workspace.reportError);
  return {
    kind: inspection.kind,
    rootEntry: inspection.rootEntry,
    dispose: workspace.dispose,
  };
}
