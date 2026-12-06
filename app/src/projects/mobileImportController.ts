import type { MobileSourceSession, ProjectMeta } from "@gim/contracts-native";
import type { PowerlineProject } from "@gim/powerline-core";
import type { MobileSessionTokens } from "../app/mobileSessionTokens";
import type { ParserWorker } from "../core/parser";
import * as bridge from "../native/bridge";
import { NativeImportSession } from "../native/importSession";
import { esc, icon } from "../ui/icons";

export interface MobileTiming {
  kind: string;
  durationMs: number;
  phases?: { stage: string; durationMs: number }[];
}

/** The narrow import surface the project controller needs. */
export interface MobileImportFlow {
  readonly isImporting: boolean;
  readonly timings: readonly MobileTiming[];
  beginImport(): number;
  progress(p: bridge.ImportProgress): void;
  showImport(): Promise<void>;
  finishImport(): void;
  finishNativeImport(): void;
  pushTiming(timing: MobileTiming): void;
}

/** Shell capabilities the import flow borrows; ownership stays in the app. */
export interface MobileImportHost {
  readonly tokens: MobileSessionTokens;
  readonly parser: ParserWorker;
  el(id: string): HTMLElement;
  notify(message: string): void;
  runUiTask(task: Promise<unknown>): void;
  openModal(title: string, content: string, actions?: string): void;
  closeModal(): void;
  bind(id: string, action: () => void): void;
  closeSource(): Promise<void>;
  sourceSession(): MobileSourceSession | undefined;
  parseStoredProject(
    meta: ProjectMeta,
    token: number,
    save: (project: PowerlineProject) => Promise<void>,
  ): Promise<PowerlineProject | undefined>;
  routeNative(meta: ProjectMeta, token: number): Promise<boolean>;
  activate(project: PowerlineProject): void;
}

type PickedInput = Awaited<ReturnType<typeof bridge.chooseNativeFile>>;

/** Owns native, sample and cached-import progress until it settles or is cancelled. */
export class MobileImportController implements MobileImportFlow {
  private nativeImport?: NativeImportSession;
  private importing = false;
  private cancellingImport = false;
  private phase?: { stage: string; started: number };
  private phases: { stage: string; durationMs: number }[] = [];
  private timingLog: MobileTiming[] = [];

  constructor(private readonly host: MobileImportHost) {}

  get isImporting() {
    return this.importing;
  }

  get timings(): readonly MobileTiming[] {
    return this.timingLog;
  }

  async showImport(): Promise<void> {
    if (this.importing) return;
    if (bridge.native) {
      await this.importNative();
      return;
    }
    const samples = await bridge.sampleNames();
    this.host.openModal(
      "导入线路工程",
      `<p>Android 应用通过系统文件选择器导入 .gim，文件仅保存在应用私有目录。</p>${bridge.previewMode ? `<label class="field">本地浏览器开发预览<select id="sample-select">${samples.map((s) => `<option>${esc(s)}</option>`).join("")}</select></label><p class="muted">这些输入由本机 demo 源包读取，正式应用中没有样本入口。</p>` : ""}`,
      bridge.previewMode
        ? '<button class="primary" id="sample-import">打开本地样本</button>'
        : "",
    );
    if (bridge.previewMode)
      this.host.bind("sample-import", () =>
        this.host.runUiTask(
          this.importSample(
            (this.host.el("sample-select") as HTMLSelectElement).value,
          ),
        ),
      );
  }

  beginImport(): number {
    this.phase = undefined;
    this.phases = [];
    this.importing = true;
    const token = this.host.tokens.beginImport();
    this.host.openModal(
      "打开 GIM 工程",
      '<div class="import-status"><span class="import-mark">' +
        icon("folder", 36) +
        '</span><strong id="progress-label">选择文件</strong><progress id="import-progress"></progress><span id="progress-detail">正在处理</span><p class="muted">正在准备本机工程来源。</p></div>',
      '<button class="secondary" id="import-cancel">取消导入</button>',
    );
    this.host.bind("import-cancel", () =>
      this.host.runUiTask(this.abortImport()),
    );
    return token;
  }

  finishImport(): void {
    this.importing = false;
  }

  finishNativeImport(): void {
    this.nativeImport = undefined;
    this.importing = false;
  }

  pushTiming(timing: MobileTiming): void {
    this.timingLog.push(timing);
  }

  progress(p: bridge.ImportProgress): void {
    if (this.phase?.stage !== p.stage) {
      if (this.phase)
        this.phases.push({
          stage: this.phase.stage,
          durationMs: performance.now() - this.phase.started,
        });
      this.phase = { stage: p.stage, started: performance.now() };
    }
    const label = this.host.el("progress-label");
    if (!label) return;
    label.textContent = p.stage;
    const progress = this.host.el("import-progress") as HTMLProgressElement;
    if (p.total != null && p.total > 0 && p.done != null) {
      progress.max = p.total;
      progress.value = p.done;
      this.host.el("progress-detail").textContent =
        p.total > 100000
          ? `${(p.done / 1048576).toFixed(1)} / ${(p.total / 1048576).toFixed(1)} MiB`
          : `${p.done.toLocaleString()} / ${p.total.toLocaleString()}`;
    } else {
      progress.removeAttribute("value");
      this.host.el("progress-detail").textContent = p.done
        ? `${p.done.toLocaleString()} 个条目`
        : "正在处理";
    }
  }

  async abortImport(): Promise<void> {
    if (!this.importing || this.cancellingImport) return;
    this.cancellingImport = true;
    const cancelledSession = this.host.tokens.beginImport();
    const attempt = this.nativeImport;
    this.host.parser.cancel();
    this.progress({ stage: "正在取消导入" });
    try {
      await bridge.cancelImport();
      await this.host.closeSource();
      await attempt?.rollback();
    } finally {
      this.cancellingImport = false;
    }
    if (!this.host.tokens.isImportCurrent(cancelledSession)) return;
    this.nativeImport = undefined;
    this.importing = false;
    this.host.closeModal();
    this.host.notify("导入已取消");
  }

  private async importNative(): Promise<void> {
    const token = this.beginImport();
    const attempt = (this.nativeImport = new NativeImportSession());
    let remove = () => {};
    try {
      remove = await bridge.importProgress((p) => {
        if (this.host.tokens.isImportCurrent(token)) this.progress(p);
      });
      if (!this.host.tokens.isImportCurrent(token)) return;
      const input = await this.chooseInput(token);
      if (!input) return;
      await this.completeNativeImport(attempt, input, token);
    } catch (error) {
      await this.failNativeImport(attempt, token, error);
    } finally {
      remove();
    }
  }

  private async chooseInput(token: number): Promise<PickedInput | undefined> {
    const input = await bridge.chooseNativeFile((p) => {
      if (this.host.tokens.isImportCurrent(token)) this.progress(p);
    });
    if (this.host.tokens.isImportCurrent(token)) return input;
    await bridge.discardImport(input.path);
    return undefined;
  }

  private async completeNativeImport(
    attempt: NativeImportSession,
    input: PickedInput,
    token: number,
  ): Promise<void> {
    const started = performance.now() - input.copyMs;
    const prepared = await attempt.prepare(input);
    if (!this.host.tokens.isImportCurrent(token)) return;
    if (await this.host.routeNative(prepared.meta, token)) return;
    const project =
      prepared.cache ??
      (await this.host.parseStoredProject(prepared.meta, token, (value) => {
        this.progress({ stage: "保存本地缓存" });
        return attempt.commit(value, this.host.sourceSession());
      }));
    if (!project || !this.host.tokens.isImportCurrent(token)) return;
    this.host.activate(project);
    this.recordNativeTiming(prepared, input, started);
    this.finishNativeImport();
    this.host.closeModal();
    if (prepared.duplicate) this.host.notify("已存在相同源包，打开本地工程");
  }

  private recordNativeTiming(
    prepared: bridge.Prepared,
    input: PickedInput,
    started: number,
  ): void {
    const phases = [
      ...this.phases,
      ...(this.phase
        ? [
            {
              stage: this.phase.stage,
              durationMs: performance.now() - this.phase.started,
            },
          ]
        : []),
    ].map((p) =>
      p.stage === "复制文件与 SHA 校验"
        ? { ...p, durationMs: input.copyMs }
        : p,
    );
    this.timingLog.push({
      kind: prepared.cache ? "duplicate-warm-open" : "cold-import",
      durationMs: performance.now() - started,
      phases,
    });
  }

  private async failNativeImport(
    attempt: NativeImportSession,
    token: number,
    error: unknown,
  ): Promise<void> {
    if (!this.host.tokens.isImportCurrent(token)) return;
    await attempt.rollback();
    if (!this.host.tokens.isImportCurrent(token)) return;
    this.finishNativeImport();
    this.host.closeModal();
    this.host.notify(String(error));
  }

  private async importSample(name: string): Promise<void> {
    if (this.importing) return;
    const token = this.beginImport(),
      started = performance.now();
    try {
      this.progress({ stage: "读取本地预览输入" });
      const data = await bridge.prepareSample(name);
      if (!this.host.tokens.isImportCurrent(token)) return;
      const cached = await bridge.loadCache(data.identity.id);
      if (!this.host.tokens.isImportCurrent(token)) return;
      const project =
        cached ??
        (await this.host.parser.project(data.files, data.identity, (p) => {
          if (this.host.tokens.isImportCurrent(token)) this.progress(p);
        }));
      if (!this.host.tokens.isImportCurrent(token)) return;
      if (!cached) {
        this.progress({ stage: "保存预览缓存" });
        await bridge.commit(project);
      }
      if (!this.host.tokens.isImportCurrent(token)) return;
      this.host.activate(project);
      this.pushTiming({
        kind: cached ? "browser-warm-preview" : "browser-cold-preview",
        durationMs: performance.now() - started,
      });
      this.importing = false;
      this.host.closeModal();
    } catch (error) {
      if (this.host.tokens.isImportCurrent(token)) {
        this.importing = false;
        this.host.closeModal();
        this.host.notify(String(error));
      }
    }
  }
}
