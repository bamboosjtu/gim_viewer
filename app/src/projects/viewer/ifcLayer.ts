import { FragmentsModels, type FragmentsModel } from "@thatopen/fragments";
import workerUrl from "@thatopen/fragments/worker?worker&url";
import { Box3, Color, Matrix4, Vector2, type PerspectiveCamera } from "three";
import { createIfcModelId } from "@gim/gim-sdk/source";
import {
  sourceBytes,
  type MobileSourceSession,
  type SourceEntry,
} from "../../native/projectSource";
import type { SourceRepresentation } from "@gim/gim-sdk/geometry";
import { createSemanticCache } from "../semantic/cache";
import { convertIfcSource } from "./ifcWorkerPort";
import { alignIfcFrame, matrixFromIfcCoordinates } from "./ifcFrame";
import type { GeometryIdentity } from "./sceneBinding";
import type { WorkActivity } from "./workActivity";

export interface IfcProgress {
  expected: number;
  processed: number;
  loaded: number;
  cached: number;
  failed: number;
  deferred: number;
  diagnostics: string[];
  anchor?: string;
  matrix?: number[];
}
type SiteIfcRow = Extract<SourceRepresentation, { kind: "ifc" }>;
type MountModel = (model: FragmentsModel, frame: Matrix4) => void;
const ranges = 4 * 1024 * 1024;
const cacheBytes = 96 * 1024 * 1024;

export function ifcRuntimeSupport() {
  if (typeof WebAssembly === "undefined")
    return "当前 WebView 不具备 WebAssembly";
  const version = Number(/Chrome\/(\d+)/.exec(navigator.userAgent)?.[1]);
  if (version > 0 && version < 95)
    return "当前 IFC 运行库要求 Chromium 95 或以上";
  return undefined;
}

async function readIfc(
  entry: SourceEntry,
  session: MobileSourceSession,
  signal: AbortSignal,
) {
  const out = new Uint8Array(entry.bytes);
  for (let offset = 0; offset < entry.bytes; offset += ranges) {
    if (signal.aborted) throw new DOMException("工程已关闭", "AbortError");
    const length = Math.min(ranges, entry.bytes - offset);
    const bytes = new Uint8Array(
      await sourceBytes(session, entry.id, offset, length),
    );
    if (bytes.byteLength !== length) throw Error("IFC 来源范围读取不完整");
    out.set(bytes, offset);
  }
  return out.buffer;
}

export class IfcLayer {
  private readonly manager = new FragmentsModels(workerUrl, {
    maxWorkers: 2,
    classicWorker: true,
  });
  private readonly controller = new AbortController();
  private readonly entries: Map<string, SourceEntry>;
  private readonly bindings = new Map<string, SiteIfcRow[]>();
  private readonly models = new Map<string, FragmentsModel>();
  private readonly cache: ReturnType<typeof createSemanticCache>;
  private anchor?: Matrix4;
  private loadId?: string;
  private managedBytes = 0;
  private task?: Promise<void>;
  private updates?: Promise<void>;
  private selection = Promise.resolve();
  private selectionId = 0;
  private refreshWanted = false;
  readonly progress: IfcProgress;
  constructor(
    private readonly paths: string[],
    entries: SourceEntry[],
    binds: SourceRepresentation[],
    private readonly session: MobileSourceSession,
    private readonly camera: PerspectiveCamera,
    private readonly activity: WorkActivity,
    private readonly mount: MountModel,
    private readonly changed: () => void,
    private readonly redraw: () => void,
  ) {
    this.manager.settings.autoCoordinate = false;
    this.entries = new Map(entries.map((e) => [e.path, e]));
    this.cache = createSemanticCache(session.sourceSha256);
    this.progress = {
      expected: paths.length,
      processed: 0,
      loaded: 0,
      cached: 0,
      failed: 0,
      deferred: 0,
      diagnostics: [],
    };
    for (const bind of binds)
      if (bind.kind === "ifc" && !bind.nonphysical) {
        const rows = this.bindings.get(bind.modelId) ?? [];
        rows.push(bind);
        this.bindings.set(bind.modelId, rows);
      }
  }
  get active() {
    return !this.controller.signal.aborted;
  }
  start() {
    return (this.task ??= this.loadAll());
  }
  private async loadAll() {
    for (const path of this.paths) {
      await this.activity.wait();
      if (!this.active) break;
      try {
        await this.load(path);
      } catch (error) {
        if (!this.active) break;
        this.progress.failed++;
        this.progress.diagnostics.push(path + " · " + String(error));
      }
      this.progress.processed++;
      this.changed();
    }
  }
  private async load(path: string) {
    const entry = this.entries.get(path);
    if (!entry) throw Error("IFC 来源未入库");
    if (entry.bytes > 64 * 1024 * 1024 || this.managedBytes >= cacheBytes) {
      this.progress.deferred++;
      this.progress.diagnostics.push(path + " · IFC 资源预算");
      return;
    }
    const domain = JSON.stringify(["ifc", path]);
    const policy = "mobile-ifc-v1-web-ifc-0.0.78-fragments-3.4.6-origin";
    const cached = await this.cache.load(domain, policy);
    const saved =
      cached instanceof Uint8Array &&
      cached.byteLength > 0 &&
      cached.byteLength <= cacheBytes
        ? cached
        : undefined;
    if (saved) {
      try {
        const shown = await this.loadModel(path, saved);
        if (shown) this.progress.cached++;
        return;
      } catch (error) {
        if (!this.active) return;
        await this.cache.forget(domain);
        this.progress.diagnostics.push(path + " · 缓存重建：" + String(error));
      }
    }
    const fragments = await convertIfcSource(
      await readIfc(entry, this.session, this.controller.signal),
      this.controller.signal,
    );
    if (!this.active) return;
    const shown = await this.loadModel(path, fragments);
    if (shown && this.active) {
      await this.cache.save(domain, policy, fragments);
      await this.cache.flush();
    }
  }
  private async loadModel(path: string, fragments: Uint8Array) {
    await this.activity.wait();
    if (!this.active) return;
    const size = fragments.byteLength;
    if (this.managedBytes + size > cacheBytes) {
      this.progress.deferred++;
      this.progress.diagnostics.push(path + " · IFC 产物超过预算");
      return;
    }
    const id = createIfcModelId(path);
    this.loadId = id;
    try {
      await this.publish(id, path, fragments);
      if (!this.active) return;
      this.managedBytes += size;
      this.progress.loaded++;
      return true;
    } catch (error) {
      this.models.delete(id);
      await this.manager.disposeModel(id).catch(() => {});
      throw error;
    } finally {
      this.loadId = undefined;
    }
  }
  private async publish(id: string, path: string, fragments: Uint8Array) {
    const model = await this.manager.load(fragments, {
      modelId: id,
      camera: this.camera,
    });
    if (!this.active) return;
    const frame = matrixFromIfcCoordinates(await model.getCoordinates());
    if (!this.active) return;
    if (model.box.isEmpty()) throw Error("IFC 无可绘制范围");
    if (!this.anchor) {
      this.anchor = frame;
      this.progress.anchor = path;
      this.progress.matrix = frame.toArray();
    }
    model.object.matrixAutoUpdate = false;
    model.object.matrix.copy(alignIfcFrame(this.anchor, frame));
    model.object.matrixWorldNeedsUpdate = true;
    this.models.set(id, model);
    model.onViewUpdated.add(() => {
      if (this.active) this.redraw();
    });
    this.mount(model, this.anchor);
    this.update();
  }
  update() {
    if (!this.active || !this.models.size || this.activity.wait()) return;
    this.refreshWanted = true;
    if (!this.updates) this.updates = this.drain();
  }
  private async drain() {
    try {
      while (this.active && this.refreshWanted) {
        if (this.activity.wait()) break;
        this.refreshWanted = false;
        await this.manager.update(true);
        if (this.active) this.redraw();
      }
    } catch (error) {
      if (this.active) this.progress.diagnostics.push(String(error));
    } finally {
      this.updates = undefined;
    }
  }
  bounds() {
    const scope = new Box3();
    for (const model of this.models.values()) {
      model.object.updateWorldMatrix(true, false);
      scope.union(model.box);
    }
    return scope;
  }
  private selectedIds(modelId: string, mask: ReadonlySet<string>) {
    return (this.bindings.get(modelId) ?? []).flatMap((row) =>
      mask.has(row.sourceId) ? [row.expressId] : [],
    );
  }
  async selectedBounds(mask: ReadonlySet<string>) {
    const scope = new Box3();
    for (const [id, model] of this.models) {
      const ids = this.selectedIds(id, mask);
      if (ids.length) scope.union(await model.getMergedBox(ids));
    }
    return scope;
  }
  select(mask: ReadonlySet<string>, isolated: boolean) {
    const revision = ++this.selectionId;
    this.selection = this.selection
      .then(async () => {
        for (const [id, model] of this.models) {
          if (!this.active || revision !== this.selectionId) return;
          const ids = this.selectedIds(id, mask);
          await model.resetColor(undefined);
          if (ids.length) await model.setColor(ids, new Color(0xffae33));
          if (isolated) {
            await model.setVisible(undefined, false);
            if (ids.length) await model.setVisible(ids, true);
          } else await model.resetVisible();
        }
        this.update();
      })
      .catch((error) => {
        if (this.active) this.progress.diagnostics.push(String(error));
      });
  }
  async pick(canvas: HTMLCanvasElement, x: number, y: number) {
    let best: { identity: GeometryIdentity; distance: number } | undefined;
    for (const [modelId, model] of this.models) {
      const hit = await model.raycast({
        dom: canvas,
        camera: this.camera,
        mouse: new Vector2(x, y),
      });
      if (!this.active) return;
      if (!hit || !(await model.getVisible([hit.localId]))[0]) continue;
      const distance = hit.point.distanceTo(this.camera.position);
      if (!best || distance < best.distance)
        best = {
          identity: {
            root: modelId,
            assembly: "",
            modelId,
            expressId: hit.localId,
          },
          distance,
        };
    }
    return best;
  }
  async dispose() {
    this.controller.abort();
    if (this.loadId) this.manager.abort(this.loadId);
    await this.task;
    await this.selection;
    await this.updates;
    for (const model of this.models.values()) model.object.removeFromParent();
    this.models.clear();
    await this.manager.dispose();
    await this.cache.close();
  }
}
