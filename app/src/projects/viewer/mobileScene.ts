import type { Box3 } from "three";
import {
  systemMemoryStatus,
  type MobileSourceSession,
  type SourceEntry,
} from "../../native/projectSource";
import type {
  MobilePhysicalPlan,
  MobileSceneBindings,
} from "../semantic/scenePlan";
import type { Selected } from "../semanticLayout";
import { DevLayer } from "./devLayer";
import { MobileLodView } from "./devLod";
import { createDevCoverage } from "./devCoverage";
import type { SceneRecovery } from "../sceneRecovery";
import { ViewerHost } from "./viewerHost";
import {
  SceneBinding,
  sameFineTarget,
  type FineTarget,
  type GeometryIdentity,
} from "./sceneBinding";
import type { IfcLayer, IfcProgress } from "./ifcLayer";
import { WorkActivity } from "./workActivity";
import { readCameraView, writeCameraView } from "./cameraView";
import "./mobileScene.css";

function button(label: string, action: () => void) {
  const el = document.createElement("button");
  el.type = "button";
  el.textContent = label;
  el.onclick = action;
  return el;
}

function tierCounts(name: string, p?: { lod1?: number; lod2?: number }) {
  return (
    (p?.lod1 ? " · " + name + " L1 " + p.lod1 : "") +
    (p?.lod2 ? " · " + name + " L2 " + p.lod2 : "")
  );
}
export class MobileScene {
  private readonly layer: DevLayer;
  private readonly coverage?: ReturnType<typeof createDevCoverage>;
  private readonly viewer: ViewerHost;
  private binding?: SceneBinding;
  private bindings?: MobileSceneBindings;
  private semanticPending = true;
  private readonly element = document.createElement("div");
  private readonly canvas = document.createElement("canvas");
  private readonly status = document.createElement("output");
  private readonly skipIfc = button("跳过当前 IFC", () =>
    this.ifc?.skipCurrent(),
  );
  private readonly activity = new WorkActivity();
  private readonly sourceSha: string;
  private selected?: Selected;
  private ifc?: IfcLayer;
  private noIfc?: IfcProgress;
  private anchorSet = false;
  private pickRequest = 0;
  private selectionRevision = 0;
  private isolated = false;
  private visible = false;
  private moved = false;
  private disposed = false;
  private release?: Promise<void>;
  private lost = false;
  private start = performance.now();
  private firstDrawn = false;
  private automaticLodWaiting = true;
  private viewRequested = false;
  private lodTimer?: ReturnType<typeof setTimeout>;
  private memoryTimer?: ReturnType<typeof setTimeout>;
  private memoryRevision = 0;
  private watchingMemory = false;
  private memoryPressure = false;
  private viewSize = "";
  private fineTarget?: FineTarget;
  private picked?: { key: string; identity: GeometryIdentity };
  private readonly host: HTMLElement | null;
  constructor(
    private readonly root: HTMLElement,
    private readonly plan: MobilePhysicalPlan,
    session: MobileSourceSession,
    entries: SourceEntry[],
    private recovery: SceneRecovery,
    private onContextLoss: () => void,
  ) {
    this.sourceSha = session.sourceSha256;
    this.host = root.closest(".mobile-source-view");
    this.element.className = "mobile-geometry";
    this.canvas.setAttribute("aria-label", "三维工程模型");
    this.status.className = "geom-state";
    this.status.setAttribute("aria-live", "polite");
    this.skipIfc.className = "geom-skip-ifc";
    this.skipIfc.hidden = true;
    this.element.append(this.canvas, this.status, this.skipIfc);
    this.element.classList.add("geom-loading");
    root.querySelector(".semantic-viewport")!.append(this.element);
    try {
      this.viewer = new ViewerHost(
        this.canvas,
        ({ calls, triangles }) => {
          this.firstDrawn = true;
          this.scheduleLod();
          this.status.dataset.firstDrawMs = String(
            Math.round(performance.now() - this.start),
          );
          this.status.dataset.firstCalls = String(calls);
          this.status.dataset.firstTriangles = String(triangles);
        },
        (frame) => {
          this.status.dataset.frame = String(frame);
          const size = this.canvas.clientWidth + "x" + this.canvas.clientHeight;
          if (size !== this.viewSize) {
            this.viewSize = size;
            this.scheduleLod();
          }
        },
        this.releaseOnPressure,
      );
    } catch (error) {
      this.element.remove();
      throw error;
    }
    this.layer = new DevLayer(
      plan.roots,
      entries,
      session,
      this.activity,
      (event) => this.changed(event),
      this.viewer.renderer.capabilities.maxTextureSize,
      plan.matrixLayout,
    );
    this.viewer.scene.add(this.layer.object);
    if (plan.roots.length) {
      this.coverage = createDevCoverage(this.layer.progress, () => {
        this.show();
        this.layer.retryDeferred();
      });
      root
        .querySelector(".sem-overview-actions")
        ?.before(this.coverage.element);
    }
    this.viewer.controls.addEventListener("start", () => {
      this.moved = true;
      this.viewRequested = true;
    });
    this.viewer.controls.addEventListener("change", () => {
      this.ifc?.update();
      this.scheduleLod();
    });
    this.bindLifecycle();
    this.bindInteraction();
    this.startModels(entries, session).catch((error) =>
      this.reportError("loadError", error),
    );
    this.changed("status");
  }
  private async startModels(
    entries: SourceEntry[],
    session: MobileSourceSession,
  ) {
    this.layer.start(this.plan.ifcPaths.length > 0);
    if (this.plan.ifcPaths.length) await this.startIfc(entries, session);
    if (!this.disposed) {
      this.layer.allowPlacement();
      if (this.layer.progress.processed === this.layer.progress.expected)
        this.changed("status");
    }
  }

  private async startIfc(entries: SourceEntry[], session: MobileSourceSession) {
    try {
      const { IfcLayer, ifcRuntimeSupport } = await import("./ifcLayer");
      if (this.disposed) return;
      const reason = ifcRuntimeSupport();
      if (reason) throw Error(reason);
      this.ifc = new IfcLayer(
        this.plan.ifcPaths,
        entries,
        this.bindings?.bindings ?? [],
        session,
        this.viewer.camera,
        this.activity,
        (model, anchor) => {
          if (this.disposed) return;
          const wasLocal = !this.anchorSet && this.visible;
          if (!this.anchorSet) {
            this.layer.setAnchor(anchor);
            this.anchorSet = true;
          }
          this.viewer.scene.add(model.object);
          if (wasLocal) this.restoreView();
          if (this.binding) this.select(this.selected);
          this.changed("geometry");
        },
        () => this.changed("status"),
        this.viewer.invalidateScene,
        this.viewer.renderer.capabilities.maxTextureSize,
      );
      this.ifc.setMemoryPressure(this.memoryPressure);
      await this.ifc.start(() => this.layer.allowPlacement());
      if (!this.disposed && this.visible && this.automaticLodWaiting)
        this.extendSceneDepth(this.bounds());
    } catch (error) {
      if (this.disposed) return;
      const n = this.plan.ifcPaths.length;
      this.noIfc = {
        expected: n,
        processed: n,
        loaded: 0,
        cached: 0,
        failed: n,
        deferred: 0,
        diagnostics: [String(error)],
      };
    }
    this.changed("status");
  }
  bindSemantics(bindings: MobileSceneBindings, selection?: Selected) {
    if (this.disposed || this.binding) return;
    this.bindings = bindings;
    this.binding = new SceneBinding({
      ...this.plan,
      ...bindings,
      diagnostics: [],
    });
    this.ifc?.bindSources(bindings.bindings);
    this.select(selection);
    this.semanticSettled();
    this.scheduleLod();
  }
  semanticSettled() {
    if (this.disposed) return;
    this.semanticPending = false;
    this.renderProgress();
  }
  private frameKey() {
    const frame = this.ifc?.progress;
    return JSON.stringify(
      frame?.matrix ? [frame.anchor, frame.matrix] : ["local"],
    );
  }
  private scheduleLod() {
    if (!this.firstDrawn || this.disposed || this.lost) return;
    if (!this.binding) return;
    if (this.automaticLodWaiting && !this.viewRequested) return;
    clearTimeout(this.lodTimer);
    this.lodTimer = setTimeout(() => {
      if (this.disposed || this.element.hidden) return;
      const view = new MobileLodView(
        this.viewer.camera,
        this.canvas.clientWidth,
        this.canvas.clientHeight,
      );
      this.layer.camera(view);
      this.ifc?.cameraLod(view);
      this.renderProgress();
    }, 200);
  }
  private saveView() {
    if (!this.visible) return;
    writeCameraView(this.sourceSha, this.frameKey(), this.viewer.cameraView());
  }
  private restoreView() {
    const stored = readCameraView(this.sourceSha, this.frameKey());
    if (stored) {
      this.moved = true;
      this.viewer.restoreView(stored, this.bounds());
    } else this.fitOverview();
  }
  private syncForeground = () => {
    if (this.disposed) return;
    const paused =
      document.hidden ||
      this.lost ||
      this.element.hidden ||
      this.host?.hasAttribute("data-obscured") === true;
    if (paused) this.saveView();
    this.activity.setPaused(paused);
    this.viewer.setPaused(paused);
    this.watchMemory(!paused);
    if (!paused) this.ifc?.update();
    this.status.dataset.paused = String(paused);
  };
  private watchMemory(enabled: boolean) {
    if (this.watchingMemory === enabled) return;
    this.watchingMemory = enabled;
    clearTimeout(this.memoryTimer);
    const revision = ++this.memoryRevision;
    if (enabled) this.requestMemorySample(revision);
  }
  private requestMemorySample(revision: number) {
    this.sampleMemory(revision).catch((error: unknown) => {
      if (this.memoryRevision === revision)
        this.reportError("loadError", error);
    });
  }
  private async sampleMemory(revision: number) {
    const status = await systemMemoryStatus();
    if (this.disposed || this.memoryRevision !== revision) return;
    if (status.lowMemory !== undefined)
      this.setMemoryPressure(status.lowMemory);
    if (!this.memoryPressure && status.availableBytes !== undefined) {
      this.layer.retryDeferred(status.availableBytes);
      this.ifc
        ?.retryDeferred(status.availableBytes)
        ?.catch((error: unknown) => this.reportError("loadError", error));
    }
    this.memoryTimer = setTimeout(
      () => this.requestMemorySample(revision),
      3000,
    );
  }
  private setMemoryPressure(pressure: boolean) {
    if (pressure === this.memoryPressure || this.disposed) return;
    this.memoryPressure = pressure;
    this.status.dataset.memoryPressure = String(pressure);
    this.layer.setMemoryPressure(pressure);
    this.ifc?.setMemoryPressure(pressure);
  }
  private trimRenderMemory = () => this.setMemoryPressure(true);
  private bindLifecycle() {
    this.viewer.controls.addEventListener("end", () => this.saveView());
    document.addEventListener("visibilitychange", this.syncForeground);
    this.host?.addEventListener(
      "gim-workspace-visibility",
      this.syncForeground,
    );
    window.addEventListener("gim-critical-memory", this.releaseOnPressure);
    window.addEventListener("gim-trim-render-memory", this.trimRenderMemory);
    this.canvas.addEventListener("webglcontextlost", (event) => {
      event.preventDefault();
      this.releaseOnPressure();
    });
    this.syncForeground();
  }
  private releaseOnPressure = () => {
    if (this.disposed || this.lost) return;
    this.lost = true;
    this.recovery.mark("lost");
    this.status.dataset.context = "lost";
    this.syncForeground();
    this.onContextLoss();
  };
  private bindInteraction() {
    let down: { x: number; y: number; id: number } | undefined;
    this.canvas.onpointerdown = (e) => {
      down = e.isPrimary
        ? { x: e.clientX, y: e.clientY, id: e.pointerId }
        : undefined;
    };
    this.canvas.onpointercancel = () => {
      down = undefined;
    };
    this.canvas.onpointerup = (e) => {
      const press = down;
      down = undefined;
      if (
        press?.id === e.pointerId &&
        Math.hypot(e.clientX - press.x, e.clientY - press.y) < 9
      )
        this.pick(e.clientX, e.clientY).catch((error) =>
          this.reportError("pickError", error),
        );
    };
    const bar = document.createElement("div");
    bar.className = "geom-tools";
    bar.append(
      button("全图", () => {
        this.fitOverview();
        this.saveView();
      }),
      button("定位", () => {
        this.locate().catch((error) => this.reportError("locateError", error));
      }),
      button("隔离", () => {
        this.isolated = !this.isolated;
        this.select(this.selected);
      }),
      button("近景", () =>
        this.locate().catch((error) => this.reportError("locateError", error)),
      ),
      button("概览", () => this.overview()),
    );
    this.element.append(bar);
  }
  private bounds() {
    const result = this.layer.bounds();
    if (this.ifc) result.union(this.ifc.bounds());
    return result;
  }
  private fitOverview() {
    const overview = this.layer.bounds();
    const scope = overview.clone();
    if (this.ifc) {
      overview.union(this.ifc.bounds(true));
      scope.union(this.ifc.bounds());
    }
    this.viewer.fitOverview(overview, scope);
    this.ifc?.update();
  }
  private reportError(
    key: "loadError" | "pickError" | "locateError",
    error: unknown,
  ) {
    if (!this.disposed) this.status.dataset[key] = String(error);
  }
  private async locate() {
    this.viewRequested = true;
    const revision = this.selectionRevision,
      box = this.layer.selectedBounds();
    try {
      if (this.ifc && this.binding)
        box.union(
          await this.ifc.selectedBounds(this.binding.mask(this.selected)),
        );
    } catch (error) {
      this.reportError("locateError", error);
    }
    if (!this.disposed && revision === this.selectionRevision) {
      if (!box.isEmpty()) {
        this.viewer.fit(box, this.bounds());
        this.ifc?.update();
      }
      this.scheduleLod();
      this.saveView();
    }
  }
  private async pick(x: number, y: number) {
    if (!this.binding) return;
    const token = ++this.pickRequest,
      revision = this.selectionRevision;
    const ray = this.viewer.ray(x, y),
      dev = this.layer.pick(ray);
    let ifc: Awaited<ReturnType<IfcLayer["pick"]>>;
    try {
      ifc = await this.ifc?.pick(this.canvas, x, y);
    } catch (error) {
      this.reportError("pickError", error);
    }
    if (
      this.disposed ||
      token !== this.pickRequest ||
      revision !== this.selectionRevision
    )
      return;
    const hit = ifc && (!dev || ifc.distance < dev.distance) ? ifc : dev;
    if (!hit) return;
    const selected = this.binding.pick(hit.identity);
    this.status.dataset.pickRoot = hit.identity.root;
    this.status.dataset.pickAssembly = hit.identity.assembly;
    this.status.dataset.pickModel = hit.identity.modelId ?? "";
    this.status.dataset.pickExpressId =
      hit.identity.expressId === undefined
        ? ""
        : String(hit.identity.expressId);
    if (selected) {
      this.picked = { key: selected.key, identity: hit.identity };
      this.root.dispatchEvent(
        new CustomEvent("gim-workspace-pick", { detail: selected }),
      );
    } else this.status.dataset.pickBinding = "无唯一来源";
  }
  get isFineSelected() {
    return !!this.fineTarget;
  }
  refine(): boolean {
    if (!this.selected || !this.binding) return false;
    if (this.isFineSelected) {
      this.clearFine();
      return true;
    }
    const target = this.binding.fineTarget(
      this.selected,
      this.picked?.identity,
    );
    if (!target) return false;
    this.fineTarget = target;
    this.layer.requestFine(new Set(target.kind === "dev" ? [target.root] : []));
    this.ifc?.fine(target.kind === "ifc" ? target : undefined);
    this.status.dataset.fineSelection = this.selected.key;
    return true;
  }
  private clearFine() {
    this.fineTarget = undefined;
    delete this.status.dataset.fineSelection;
    this.layer.requestFine(new Set());
    this.ifc?.fine();
  }
  private overview() {
    this.element.hidden = true;
    this.root.classList.remove("has-mobile-geometry");
    this.syncForeground();
  }
  show() {
    if (!this.visible) return;
    this.element.hidden = false;
    this.syncForeground();
    this.scheduleLod();
    this.element.classList.remove("geom-loading");
    this.root.classList.add("has-mobile-geometry");
    this.viewer.invalidate();
  }
  select(selection?: Selected) {
    const binding = this.binding;
    if (!binding) return;
    if (this.picked?.key !== selection?.key) this.picked = undefined;
    if (this.fineTarget) {
      const target = binding.fineTarget(selection, this.picked?.identity);
      if (selection && sameFineTarget(this.fineTarget, target))
        this.status.dataset.fineSelection = selection.key;
      else this.clearFine();
    }
    ++this.selectionRevision;
    this.selected = selection;
    if (!selection) this.isolated = false;
    const mask = binding.mask(selection);
    const resolutions = new Map<string, boolean>();
    const matches = (identity: GeometryIdentity) => {
      if (!mask.size) return false;
      const key = identity.root + "\0" + identity.assembly;
      const cached = resolutions.get(key);
      if (cached !== undefined) return cached;
      const sources = binding.sources(identity);
      const result = sources.length > 0 && sources.every((id) => mask.has(id));
      resolutions.set(key, result);
      return result;
    };
    this.layer.select(matches, this.isolated);
    this.ifc?.select(mask, this.isolated);
    this.viewer.invalidate();
    this.status.dataset.selected = selection?.key ?? "";
    this.status.dataset.isolated = String(this.isolated);
  }
  private changed(event: "geometry" | "status") {
    if (this.disposed) return;
    const baseReady =
      this.layer.progress.processed === this.layer.progress.expected &&
      (!this.plan.ifcPaths.length ||
        (this.ifc?.progress ?? this.noIfc)?.processed ===
          this.plan.ifcPaths.length);
    if (baseReady && this.automaticLodWaiting) {
      this.automaticLodWaiting = false;
      this.recovery.finish();
      if (this.visible) {
        if (this.moved) this.extendSceneDepth(this.bounds());
        else this.fitOverview();
      }
      this.scheduleLod();
    }
    if (!this.lost) this.renderProgress();
    if (event === "geometry") {
      if (!this.visible) {
        this.visible = true;
        this.restoreView();
        this.show();
      } else {
        this.viewer.invalidateScene();
      }
    }
  }
  private extendSceneDepth(bounds: Box3) {
    if (this.viewer.extendSceneDepth(bounds)) this.ifc?.update();
  }
  private updateIfcProgress(ifc?: IfcProgress) {
    const current = ifc?.current ?? "";
    if (this.skipIfc.hidden !== !current) this.skipIfc.hidden = !current;
    if (this.skipIfc.title !== current) this.skipIfc.title = current;
    if (!ifc) return;
    const snapshot = JSON.stringify(ifc);
    if (this.status.dataset.ifc === snapshot) return;
    this.status.dataset.ifc = snapshot;
    if (ifc.diagnostics.length) this.status.title = ifc.diagnostics.join("\n");
  }
  private renderProgress() {
    const p = this.layer.progress;
    const ifc = this.ifc?.progress ?? this.noIfc;
    const progress = JSON.stringify(p);
    if (this.status.dataset.progress !== progress) {
      this.status.dataset.progress = progress;
      this.coverage?.update();
    }
    this.updateIfcProgress(ifc);
    const text =
      `DEV L0 ${p.processed}/${p.expected} · 已显示 ${p.visible}` +
      (p.incomplete ? ` · 来源缺口 ${p.incomplete}` : "") +
      (p.deferred ? ` · 容量暂缓 ${p.deferred}` : "") +
      (p.current && p.processed < p.expected ? " · 装载中" : "") +
      tierCounts("DEV", p) +
      (ifc
        ? ` · IFC L0 ${ifc.loaded}/${ifc.expected}`
        : this.plan.ifcPaths.length
          ? " · IFC 准备中"
          : "") +
      (ifc?.failed ? ` · IFC 缺口 ${ifc.failed}` : "") +
      (ifc?.deferred ? ` · IFC 暂缓 ${ifc.deferred}` : "") +
      tierCounts("IFC", ifc) +
      (this.binding
        ? ""
        : this.semanticPending
          ? " · 工程树准备中"
          : " · 工程语义暂不可用");
    if (this.status.textContent !== text) this.status.textContent = text;
  }
  dispose() {
    if (this.disposed) return this.release;
    this.saveView();
    this.disposed = true;
    this.watchMemory(false);
    clearTimeout(this.lodTimer);
    this.recovery.finish();
    document.removeEventListener("visibilitychange", this.syncForeground);
    this.host?.removeEventListener(
      "gim-workspace-visibility",
      this.syncForeground,
    );
    window.removeEventListener("gim-critical-memory", this.releaseOnPressure);
    window.removeEventListener("gim-trim-render-memory", this.trimRenderMemory);
    this.activity.setPaused(false);
    this.element.remove();
    this.root.classList.remove("has-mobile-geometry");
    this.coverage?.element.remove();
    if (this.lost) this.finishRelease();
    this.layer.dispose();
    if (this.ifc) {
      this.release = this.ifc.dispose(this.lost).catch((error) => {
        this.root.dataset.geometryReleaseError = String(error);
      });
      if (!this.lost)
        this.release = this.release.finally(() => this.finishRelease());
    } else if (!this.lost) this.finishRelease();
    return this.release;
  }
  private finishRelease() {
    this.root.dataset.geometryRelease = JSON.stringify(this.viewer.dispose());
  }
}
