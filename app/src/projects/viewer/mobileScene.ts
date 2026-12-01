import type {
  MobileSourceSession,
  SourceEntry,
} from "../../native/projectSource";
import type { MobileScenePlan } from "../semantic/scenePlan";
import type { Selected } from "../semanticLayout";
import { DevLayer } from "./devLayer";
import { ViewerHost } from "./viewerHost";
import { SceneBinding, type GeometryIdentity } from "./sceneBinding";
import "./mobileScene.css";

function button(label: string, action: () => void) {
  const el = document.createElement("button");
  el.type = "button";
  el.textContent = label;
  el.onclick = action;
  return el;
}

export class MobileScene {
  private readonly layer: DevLayer;
  private readonly viewer: ViewerHost;
  private readonly binding: SceneBinding;
  private readonly element = document.createElement("div");
  private readonly canvas = document.createElement("canvas");
  private readonly status = document.createElement("output");
  private selected?: Selected;
  private isolated = false;
  private visible = false;
  private moved = false;
  private disposed = false;
  private start = performance.now();
  constructor(
    private readonly root: HTMLElement,
    private readonly plan: MobileScenePlan,
    session: MobileSourceSession,
    entries: SourceEntry[],
  ) {
    this.binding = new SceneBinding(plan);
    this.element.className = "mobile-geometry";
    this.canvas.setAttribute("aria-label", "三维工程模型");
    this.status.className = "geom-state";
    this.status.setAttribute("aria-live", "polite");
    this.element.append(this.canvas, this.status);
    this.element.classList.add("geom-loading");
    root.querySelector(".semantic-viewport")!.append(this.element);
    try {
      this.viewer = new ViewerHost(this.canvas, ({ calls, triangles }) => {
        this.status.dataset.firstDrawMs = String(
          Math.round(performance.now() - this.start),
        );
        this.status.dataset.firstCalls = String(calls);
        this.status.dataset.firstTriangles = String(triangles);
      });
    } catch (error) {
      this.element.remove();
      throw error;
    }
    this.layer = new DevLayer(plan.roots, entries, session, (event) =>
      this.changed(event),
    );
    this.viewer.scene.add(this.layer.object);
    this.viewer.controls.addEventListener("start", () => {
      this.moved = true;
    });
    this.canvas.addEventListener("webglcontextlost", (event) => {
      event.preventDefault();
      if (!this.disposed)
        this.status.textContent = "图形上下文已丢失，可继续查阅工程资料";
    });
    this.bindInteraction();
    this.layer.start();
    this.changed("status");
  }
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
        this.pick(e.clientX, e.clientY);
    };
    const bar = document.createElement("div");
    bar.className = "geom-tools";
    bar.append(
      button("全图", () => this.viewer.fit(this.layer.bounds())),
      button("定位", () => this.viewer.fit(this.layer.selectedBounds())),
      button("隔离", () => {
        this.isolated = !this.isolated;
        this.select(this.selected);
      }),
      button("近景", () => this.detail()),
      button("概览", () => this.overview()),
    );
    this.element.append(bar);
  }
  private pick(x: number, y: number) {
    const hit = this.layer.pick(this.viewer.ray(x, y));
    if (!hit) return;
    const selected = this.binding.pick(hit.identity);
    this.status.dataset.pickRoot = hit.identity.root;
    this.status.dataset.pickAssembly = hit.identity.assembly;
    if (selected)
      this.root.dispatchEvent(
        new CustomEvent("gim-workspace-pick", { detail: selected }),
      );
    else this.status.dataset.pickBinding = "无唯一来源";
  }
  private detail() {
    if (!this.selected) return;
    const mask = this.binding.mask(this.selected);
    for (const binding of this.plan.bindings)
      if (binding.kind === "dev" && mask.has(binding.sourceId))
        this.layer.requestDetail(binding.rootOccurrence);
  }
  private overview() {
    this.element.hidden = true;
    this.root.classList.remove("has-mobile-geometry");
  }
  show() {
    if (!this.visible) return;
    this.element.hidden = false;
    this.element.classList.remove("geom-loading");
    this.root.classList.add("has-mobile-geometry");
    this.viewer.invalidate();
  }
  select(selection?: Selected) {
    this.selected = selection;
    if (!selection) this.isolated = false;
    const mask = this.binding.mask(selection);
    const resolutions = new Map<string, boolean>();
    const matches = (identity: GeometryIdentity) => {
      if (!mask.size) return false;
      const key = identity.root + "\0" + identity.assembly;
      const cached = resolutions.get(key);
      if (cached !== undefined) return cached;
      const sources = this.binding.sources(identity);
      const result = sources.length > 0 && sources.every((id) => mask.has(id));
      resolutions.set(key, result);
      return result;
    };
    this.layer.select(matches, this.isolated);
    this.viewer.invalidate();
    this.status.dataset.selected = selection?.key ?? "";
    this.status.dataset.isolated = String(this.isolated);
  }
  private changed(event: "geometry" | "status" | "settled") {
    if (this.disposed) return;
    const p = this.layer.progress;
    this.status.dataset.progress = JSON.stringify(p);
    this.status.textContent =
      `DEV ${p.processed}/${p.expected} · 已显示 ${p.visible}` +
      (p.incomplete ? ` · 来源缺口 ${p.incomplete}` : "") +
      (p.deferred ? ` · 资源限制 ${p.deferred}` : "") +
      (p.detailed ? ` · 近景 ${p.detailed}` : "") +
      (this.plan.ifcPaths.length
        ? ` · IFC ${this.plan.ifcPaths.length} 项`
        : "");
    if (event === "geometry") {
      if (!this.visible) {
        this.visible = true;
        this.viewer.fit(this.layer.bounds());
        this.show();
      }
      this.viewer.invalidate();
    } else if (event === "settled" && !this.moved && this.visible)
      this.viewer.fit(this.layer.bounds());
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.layer.dispose();
    this.root.dataset.geometryRelease = JSON.stringify(this.viewer.dispose());
    this.element.remove();
    this.root.classList.remove("has-mobile-geometry");
  }
}
