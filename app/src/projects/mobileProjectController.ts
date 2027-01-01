import { hasErrorCode } from "@gim/contracts-native/errors.js";
import type { PowerlineProject } from "@gim/powerline-core";
import type { MobileSessionTokens } from "../app/mobileSessionTokens";
import type { ParserWorker } from "../core/parser";
import * as bridge from "../native/bridge";
import { esc, icon } from "../ui/icons";
import { projectList } from "../ui/projectList";
import type { MobileImportFlow } from "./mobileImportController";
import { ProjectHost } from "./projectHost";
import { SceneRecovery } from "./sceneRecovery";

/** Shell capabilities the project flow borrows; ownership stays in the app. */
export interface MobileProjectHost {
  readonly tokens: MobileSessionTokens;
  readonly parser: ParserWorker;
  readonly imports: MobileImportFlow;
  notify(message: string): void;
  runUiTask(task: Promise<unknown>): void;
  openModal(title: string, content: string, actions?: string): void;
  closeModal(): void;
  bind(id: string, action: () => void): void;
  showPluginManagement(): Promise<void>;
  persist(): void;
  activate(project: PowerlineProject): void;
  clearProjectView(): void;
  currentProjectId(): string | undefined;
  afterNativeSourceOpen(): void;
}

/** Owns the source lease and the project list/open/delete flows. */
export class MobileProjectController {
  private readonly sourceHost = new ProjectHost();

  constructor(private readonly host: MobileProjectHost) {}

  get visible() {
    return this.sourceHost.visible;
  }

  get lineSession() {
    return this.sourceHost.session;
  }
  get pluginProject() {
    return this.sourceHost.pluginProject;
  }

  handleBack(): boolean {
    return this.sourceHost.handleBack();
  }

  obscure(obscured: boolean): void {
    this.sourceHost.setObscured(obscured);
  }

  private openingToken?: number;

  async cancelOpening(): Promise<void> {
    if (this.openingToken === undefined) return;
    this.openingToken = undefined;
    const closing = this.sourceHost.close();
    this.host.clearProjectView();
    localStorage.removeItem("gim-mobile-last-project");
    await closing;
  }

  closeSourceSilently(): void {
    void this.sourceHost.close().catch(() => {});
  }
  clearRecent() {
    this.sourceHost.clearRecent();
  }

  async showProjects(): Promise<void> {
    if (this.host.imports.isImporting) return;
    const session = this.host.tokens.session.current;
    const projects = await bridge.listProjects();
    if (
      !this.host.tokens.session.isCurrent(session) ||
      this.host.imports.isImporting
    )
      return;
    this.host.openModal(
      "我的工程",
      projectList(projects),
      `${bridge.native ? '<button class="secondary" id="project-plugins">插件管理</button>' : ""}<button class="primary" id="import-project">${icon("plus", 18)}导入工程</button>`,
    );
    if (bridge.native)
      this.host.bind("project-plugins", () =>
        this.host.runUiTask(this.host.showPluginManagement()),
      );
    this.host.bind("import-project", () =>
      this.host.runUiTask(this.host.imports.showImport()),
    );
    document.querySelectorAll<HTMLButtonElement>("[data-open]").forEach(
      (b) =>
        (b.onclick = () => {
          this.host.closeModal();
          this.host.runUiTask(
            this.openProject(projects[Number(b.dataset.open)]),
          );
        }),
    );
    document
      .querySelectorAll<HTMLButtonElement>("[data-delete]")
      .forEach(
        (b) =>
          (b.onclick = () =>
            this.confirmDelete(projects[Number(b.dataset.delete)])),
      );
  }

  private confirmDelete(meta: bridge.ProjectMeta): void {
    this.host.openModal(
      "删除本地工程",
      `<p>删除「${esc(meta.name)}」的源包、派生缓存与视图设置。再次查看时需要重新导入。</p>`,
      '<button class="secondary" id="delete-cancel">保留工程</button><button class="danger" id="delete-confirm">删除工程</button>',
    );
    this.host.bind("delete-cancel", () =>
      this.host.runUiTask(this.showProjects()),
    );
    this.host.bind("delete-confirm", () =>
      this.host.runUiTask(
        (async () => {
          try {
            await this.deleteProject(meta);
          } catch (error) {
            this.host.notify(`删除失败：${String(error)}`);
          }
        })(),
      ),
    );
  }

  private async deleteProject(meta: bridge.ProjectMeta): Promise<void> {
    this.sourceHost.forget(meta.sha256);
    if (this.sourceHost.session?.id === meta.id) {
      await this.sourceHost.close();
      localStorage.removeItem("gim-mobile-last-project");
    }
    if (
      (meta.projectType && meta.projectType !== "transmission_line") ||
      (meta.sourceMagic && meta.sourceMagic !== "GIMPKGT")
    ) {
      const { clearSemanticCache } = await import("./semantic/cache");
      await clearSemanticCache(meta.sha256);
    }
    await bridge.deleteProject(meta.id);
    new SceneRecovery(meta.sha256).reset();
    localStorage.removeItem(`gim-mobile-ui:${meta.id}`);
    localStorage.removeItem(`gim-mobile-semantic-ui:${meta.sha256}`);
    localStorage.removeItem(`gim-mobile-camera:${meta.sha256}`);
    if (this.host.currentProjectId() === meta.id) {
      this.host.clearProjectView();
      localStorage.removeItem(`gim-mobile-ui:${meta.id}`);
      localStorage.removeItem("gim-mobile-last-project");
    }
    await this.showProjects();
  }

  async openProject(meta: bridge.ProjectMeta): Promise<void> {
    if (this.host.imports.isImporting) return;
    this.host.persist();
    const token = this.host.imports.beginImport(),
      start = performance.now();
    try {
      this.host.imports.progress({ stage: "打开本地工程" });
      if (!(await this.openStored(meta, token))) return;
      if (!this.host.tokens.session.isCurrent(token)) return;
      this.host.imports.pushTiming({
        kind: "warm-open",
        durationMs: performance.now() - start,
      });
      this.host.imports.finishImport();
      this.host.closeModal();
    } catch (error) {
      if (this.host.tokens.session.isCurrent(token)) {
        this.host.imports.finishImport();
        this.host.closeModal();
        this.host.notify(`打开失败：${String(error)}`);
      }
    }
  }

  /** File imports and library opens publish the map and plugin context together. */
  async openStored(
    meta: bridge.ProjectMeta,
    token: number,
    prepared?: { cache: bridge.Prepared["cache"]; save: typeof bridge.commit },
  ): Promise<boolean> {
    const current = () => this.host.tokens.session.isCurrent(token);
    if (!current()) return false;
    this.openingToken = token;
    try {
      if (bridge.native && (await this.routeNative(meta, token))) return false;
      if (!current()) return false;
      let project = prepared ? prepared.cache : await bridge.loadCache(meta.id);
      if (!current()) return false;
      if (!project) {
        this.host.imports.progress({ stage: "更新工程索引" });
        const save = prepared?.save ?? bridge.commit;
        project = await this.parseStoredProject(meta, token, (value) =>
          save(value, this.sourceHost.session),
        );
      }
      if (!project || !current()) return false;
      if (bridge.native)
        this.sourceHost.activateLine(meta, project.id, project.sourceSha256);
      this.host.activate(project);
      return true;
    } catch (error) {
      if (bridge.native && current()) await this.cancelOpening();
      throw error;
    } finally {
      if (this.openingToken === token && current())
        this.openingToken = undefined;
    }
  }

  private async routeNative(
    meta: bridge.ProjectMeta,
    token: number,
    fallback?: string,
  ): Promise<boolean> {
    const opened = await this.sourceHost.open(
      meta,
      () => this.host.tokens.session.isCurrent(token),
      () => this.host.runUiTask(this.showProjects()),
      fallback,
    );
    if (!opened) return false;
    if (this.host.tokens.session.isCurrent(token)) {
      this.host.afterNativeSourceOpen();
      this.host.imports.finishNativeImport();
      this.host.closeModal();
    }
    return true;
  }

  private async parseStoredProject(
    meta: bridge.ProjectMeta,
    token: number,
    save: (project: PowerlineProject) => Promise<void>,
  ): Promise<PowerlineProject | undefined> {
    try {
      return await this.readLineProject(meta, token, save);
    } catch (error) {
      if (
        !hasErrorCode(error, "RESOURCE_LIMIT") ||
        !this.host.tokens.session.isCurrent(token)
      )
        throw error;
      await this.routeNative(
        meta,
        token,
        "线路模型内存不足，可在原始目录浏览。",
      );
    }
  }

  private async readLineProject(
    meta: bridge.ProjectMeta,
    token: number,
    save: (project: PowerlineProject) => Promise<void>,
  ): Promise<PowerlineProject | undefined> {
    const files = await bridge.readEntries(meta.id, this.sourceHost.session);
    if (!this.host.tokens.session.isCurrent(token)) return;
    const { id, name, sha256, size } = meta;
    const project = await this.host.parser.project(
      files,
      { id, name, sha256, size },
      (value) => {
        if (this.host.tokens.session.isCurrent(token))
          this.host.imports.progress(value);
      },
    );
    if (!this.host.tokens.session.isCurrent(token)) return;
    await save(project);
    return project;
  }
}
