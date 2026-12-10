import { stationPaletteCacheSuffix } from "@gim/gim-primitives/geometry/stationPalette.js";
import { FragmentsModels, type FragmentsModel } from "@thatopen/fragments";
import workerUrl from "@thatopen/fragments/worker?worker&url";
import {
  Box3,
  Color,
  Matrix4,
  Vector2,
  Vector3,
  Raycaster,
  type Object3D,
  type PerspectiveCamera,
} from "three";
import { createIfcModelId } from "@gim/gim-sdk/source";
import { observeFragmentVisualChanges } from "@gim/gim-primitives/geometry/renderDemand.js";
import { ModelMemoryError, requireMemory } from "../modelMemory";
import {
  sourceBytes,
  systemMemoryBytes,
  type MobileSourceSession,
  type SourceEntry,
} from "../../native/projectSource";
import type { SourceRepresentation } from "@gim/gim-sdk/geometry";
import { createSemanticCache } from "../semantic/cache";
import { convertIfcSource } from "./ifcWorkerPort";
import { alignIfcFrame, matrixFromIfcCoordinates } from "./ifcFrame";
import type { WorkActivity } from "./workActivity";
import { IfcSourceTask } from "./ifcSourceTask";
import { IfcTiers } from "./ifcTiers";
import type { MobileLodView } from "./devLod";

export interface IfcProgress {
  lod1?: number;
  lod2?: number;
  expected: number;
  processed: number;
  loaded: number;
  cached: number;
  failed: number;
  deferred: number;
  diagnostics: string[];
  anchor?: string;
  matrix?: number[];
  current?: string;
}
type SiteIfcRow = Extract<SourceRepresentation, { kind: "ifc" }>;
type MountModel = (model: FragmentsModel, frame: Matrix4) => void;
const ranges = 4 * 1024 * 1024;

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
  const available = await systemMemoryBytes();
  requireMemory(entry.bytes, available, "IFC 转换缓冲区");
  if (signal.aborted) throw new DOMException("工程已关闭", "AbortError");
  let out: Uint8Array<ArrayBuffer>;
  try {
    out = new Uint8Array(entry.bytes);
  } catch (error) {
    if (error instanceof RangeError)
      throw new ModelMemoryError(
        "IFC 转换缓冲区",
        Math.max(entry.bytes, (available ?? 0) + 8 * 1024 * 1024),
      );
    throw error;
  }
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

function overviewHeightLimit(box: Box3) {
  const size = box.getSize(new Vector3());
  return 4 * Math.max(size.x, size.z, 1);
}

async function readOverviewBox(
  model: FragmentsModel,
  source: IfcSourceTask,
  heightLimit: number,
) {
  const markers = new Set(
    await source.wait(
      model.getItemsByQuery({
        categories: [/^IFCBUILDINGELEMENTPROXY$/i],
        attributes: {
          aggregation: "exclusive",
          queries: [
            { name: /^Name$/i, value: /^BCModCube$/ },
            { name: /^Description$/i, value: /^BCModCube$/ },
          ],
        },
      }),
    ),
  );
  source.check();
  const ids = await source.wait(model.getItemsIdsWithGeometry());
  source.check();
  const included = ids.filter((id) => !markers.has(id));
  if (!included.length) return;
  const boxes = await source.wait(model.getBoxes(included));
  const overview = new Box3();
  for (const box of boxes)
    if (box.max.y - box.min.y <= heightLimit) overview.union(box);
  return overview.isEmpty() ? undefined : overview;
}

export class IfcLayer {
  private readonly manager = new FragmentsModels(workerUrl, {
    maxWorkers: 2,
    classicWorker: true,
  });
  private readonly controller = new AbortController();
  private readonly entries: Map<string, SourceEntry>;
  private readonly bindings = new Map<string, SiteIfcRow[]>();
  private readonly ambiguousIds = new Set<string>();
  private readonly pathsById = new Map<string, string>();
  private readonly models = new Map<string, FragmentsModel>();
  private readonly overviewBoxes = new WeakMap<FragmentsModel, Box3>();
  private readonly registeredTiers = new Set<string>();
  private readonly visualListeners = new Map<string, () => void>();
  private readonly cache: ReturnType<typeof createSemanticCache>;
  private anchor?: Matrix4;
  private current?: IfcSourceTask;
  private writes = Promise.resolve();
  private task?: Promise<void>;
  private readonly memoryDeferred = new Map<string, number>();
  private idle = false;
  private updates?: Promise<void>;
  private selection = Promise.resolve();
  private selectionId = 0;
  private tiers: IfcTiers;
  private selected = new Map<string, Set<number>>();
  private isolated = false;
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
    textureSize = 2048,
  ) {
    this.manager.settings.autoCoordinate = false;
    this.entries = new Map(entries.map((e) => [e.path, e]));
    for (const path of paths) {
      const id = createIfcModelId(path);
      if (this.pathsById.has(id)) this.ambiguousIds.add(id);
      else this.pathsById.set(id, path);
    }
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
    this.indexBindings(binds);
    this.tiers = new IfcTiers(
      session.sourceSha256,
      activity,
      (path, signal) => readIfc(this.entries.get(path)!, session, signal),
      textureSize,
      (id, ids) => this.setFarVisibility(id, ids),
      () => {
        if (!this.active) return;
        Object.assign(this.progress, this.tiers.counts());
        this.changed();
        this.redraw();
      },
      (reason) => {
        if (this.active) {
          this.progress.diagnostics.push(reason);
          this.changed();
        }
      },
    );
  }
  private indexBindings(binds: SourceRepresentation[]) {
    for (const bind of binds)
      if (bind.kind === "ifc" && !bind.nonphysical) {
        const rows = this.bindings.get(bind.modelId) ?? [];
        rows.push(bind);
        this.bindings.set(bind.modelId, rows);
      }
  }
  bindSources(binds: SourceRepresentation[]) {
    if (!this.active || this.bindings.size) return;
    this.indexBindings(binds);
    for (const [id, model] of this.models) this.registerTiers(id, model);
  }
  get active() {
    return !this.controller.signal.aborted;
  }
  start(allowDev: () => void) {
    return (this.task ??= this.loadAll(this.paths, allowDev));
  }
  retryDeferred(available: number) {
    if (!this.active || !this.idle || !this.memoryDeferred.size) return;
    const paths = Array.from(this.memoryDeferred)
      .filter(([, required]) => available >= required)
      .map(([path]) => path);
    if (paths.length) return (this.task = this.loadAll(paths));
  }
  private async loadAll(paths: string[], allowDev?: () => void) {
    this.idle = false;
    for (const path of paths) {
      await this.activity.wait();
      if (!this.active) break;
      await this.loadSource(path);
      if (this.active && this.anchor && allowDev) {
        allowDev();
        allowDev = undefined;
      }
    }
    if (this.active) allowDev?.();
    this.idle = true;
  }
  skipCurrent() {
    this.current?.stop("用户跳过");
  }
  private async loadSource(path: string) {
    if (!this.active) return;
    const retry = this.memoryDeferred.has(path);
    const source = new IfcSourceTask(path);
    this.current = source;
    this.progress.current = path;
    this.changed();
    try {
      await source.wait(this.load(source));
      if (this.memoryDeferred.delete(path)) this.progress.deferred--;
    } catch (error) {
      if (!this.active) return;
      if (!source.reason && error instanceof ModelMemoryError) {
        this.memoryDeferred.set(path, error.retryBytes ?? Infinity);
        if (!retry) {
          this.progress.deferred++;
          this.progress.diagnostics.push(path + " · " + String(error));
        }
      } else {
        if (this.memoryDeferred.delete(path)) this.progress.deferred--;
        if (source.reason) this.progress.deferred++;
        else this.progress.failed++;
        this.progress.diagnostics.push(
          path + " · " + (source.reason ?? String(error)),
        );
      }
    } finally {
      this.current = undefined;
      this.progress.current = undefined;
    }
    if (this.active) {
      if (!retry) this.progress.processed++;
      this.changed();
    }
  }
  private async load(source: IfcSourceTask) {
    const path = source.path;
    if (this.ambiguousIds.has(createIfcModelId(path)))
      throw Error("IFC 来源路径对应多个同一模型标识");
    const entry = this.entries.get(path);
    if (!entry) throw Error("IFC 来源未入库");
    const domain = JSON.stringify(["ifc", path]) + stationPaletteCacheSuffix();
    const policy =
      "mobile-ifc-v1-web-ifc-0.0.78-fragments-3.4.6-origin-gross-l0" +
      stationPaletteCacheSuffix();
    const cached = await this.cache.load(domain, policy);
    source.check();
    const saved =
      cached instanceof Uint8Array && cached.byteLength > 0
        ? cached
        : undefined;
    if (saved) {
      try {
        const shown = await this.enqueueMount(source, saved);
        if (shown) this.progress.cached++;
        return;
      } catch (error) {
        source.check();
        if (error instanceof ModelMemoryError) throw error;
        await this.cache.forget(domain);
        source.check();
        this.progress.diagnostics.push(path + " · 缓存重建：" + String(error));
      }
    }
    const fragments = await convertIfcSource(
      await readIfc(entry, this.session, source.signal),
      source.signal,
    );
    source.check();
    const shown = await this.enqueueMount(source, fragments);
    if (shown && this.active) this.persist(domain, policy, fragments);
  }
  private enqueueMount(source: IfcSourceTask, fragments: Uint8Array) {
    return this.activity.run(() =>
      source.wait(this.loadModel(source, fragments)),
    );
  }
  private persist(domain: string, policy: string, fragments: Uint8Array) {
    // Publish the drawable first. Cache failures remain local to this source.
    this.writes = this.writes.then(async () => {
      try {
        await this.cache.save(domain, policy, fragments);
        await this.cache.flush();
      } catch (error) {
        this.progress.diagnostics.push("IFC 缓存写入：" + String(error));
      }
    });
  }
  private async loadModel(source: IfcSourceTask, fragments: Uint8Array) {
    await this.activity.wait();
    source.check();
    requireMemory(
      fragments.byteLength,
      await systemMemoryBytes(),
      "IFC 几何装载",
    );
    source.check();
    const id = createIfcModelId(source.path);
    const cancel = () => this.manager.abort(id);
    source.signal.addEventListener("abort", cancel, { once: true });
    try {
      await this.publish(id, source, fragments);
      source.check();
      this.progress.loaded++;
      return true;
    } catch (error) {
      this.models.delete(id);
      this.visualListeners.get(id)?.();
      this.visualListeners.delete(id);
      await this.manager.disposeModel(id).catch(() => {});
      throw error;
    } finally {
      source.signal.removeEventListener("abort", cancel);
    }
  }
  private async publish(
    id: string,
    source: IfcSourceTask,
    fragments: Uint8Array,
  ) {
    const model = await this.manager.load(fragments, { modelId: id });
    model.frozen = true;
    source.check();
    const frame = matrixFromIfcCoordinates(
      await source.wait(model.getCoordinates()),
    );
    source.check();
    const localBox = model.box;
    if (localBox.isEmpty()) throw Error("IFC 无可绘制范围");
    const heightLimit = overviewHeightLimit(localBox);
    if (localBox.max.y - localBox.min.y > heightLimit) {
      // The model is still detached, so the returned box is in model space.
      const overviewBox = await readOverviewBox(
        model,
        source,
        heightLimit,
      ).catch(() => undefined);
      source.check();
      if (overviewBox) this.overviewBoxes.set(model, overviewBox);
    }
    if (!this.anchor) {
      this.anchor = frame;
      this.progress.anchor = source.path;
      this.progress.matrix = frame.toArray();
    }
    model.object.matrixAutoUpdate = false;
    if (import.meta.env.VITE_GIM_GPU_DIAGNOSTICS === "1")
      model.object.userData.gpuSource = "ifc-l0";
    model.object.matrix.copy(alignIfcFrame(this.anchor, frame));
    model.object.matrixWorldNeedsUpdate = true;
    this.models.set(id, model);
    this.visualListeners.set(id, this.observeModel(model));
    this.mount(model, this.anchor);
    // Fragments reads matrixWorld for culling before Three renders the scene.
    model.object.updateWorldMatrix(true, false);
    model.useCamera(this.camera);
    model.frozen = false;
    this.registerTiers(id, model);
    this.update();
  }
  private observeModel(model: FragmentsModel) {
    // Fragments freezes tile matrices while assembling them off-scene.
    // Late tiles need their own world update under our static model group.
    const place = ({ value }: { value: Object3D }) => {
      value.matrixWorldNeedsUpdate = true;
    };
    for (const tile of model.tiles.values()) place({ value: tile });
    model.tiles.onItemSet.add(place);
    const stopRedraw = observeFragmentVisualChanges(model, () => {
      if (this.active) this.redraw();
    });
    return () => {
      model.tiles.onItemSet.remove(place);
      stopRedraw();
    };
  }
  private registerTiers(id: string, model: FragmentsModel) {
    const bindings = this.bindings.get(id);
    const path = this.pathsById.get(id);
    if (
      !bindings?.length ||
      !path ||
      !this.anchor ||
      this.registeredTiers.has(id)
    )
      return;
    this.registeredTiers.add(id);
    this.tiers
      .register(id, path, model, this.anchor, bindings)
      .then(() => {
        if (this.active && this.models.get(id) === model)
          this.tiers.select(
            id,
            [...(this.selected.get(id) ?? [])],
            this.isolated,
          );
      })
      .catch((error) => {
        if (this.active)
          this.progress.diagnostics.push(
            path + " · 区域细化不可用：" + String(error),
          );
      });
  }
  cameraLod(view: MobileLodView) {
    this.tiers.camera(view);
  }
  setMemoryPressure(pressure: boolean) {
    this.tiers.setMemoryPressure(pressure);
  }
  fine(object?: { modelId: string; expressId: number }) {
    this.tiers.fine(object);
  }
  private setFarVisibility(id: string, ids: number[]) {
    if (!ids.length || !this.active) return;
    this.selection = this.selection
      .then(async () => {
        const model = this.models.get(id);
        if (!model || !this.active) return;
        const show: number[] = [],
          hide: number[] = [];
        for (const n of ids)
          (this.tiers.hides(id, n) ||
          (this.isolated && !this.selected.get(id)?.has(n))
            ? hide
            : show
          ).push(n);
        if (show.length) await model.setVisible(show, true);
        if (this.active && hide.length) await model.setVisible(hide, false);
        this.update();
      })
      .catch((e) => {
        if (this.active) this.progress.diagnostics.push(String(e));
      });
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
      }
    } catch (error) {
      if (this.active) this.progress.diagnostics.push(String(error));
    } finally {
      this.updates = undefined;
    }
  }
  bounds(overview = false) {
    const scope = new Box3();
    for (const model of this.models.values()) {
      model.object.updateWorldMatrix(true, false);
      const box = overview ? this.overviewBoxes.get(model) : undefined;
      scope.union(
        box ? box.clone().applyMatrix4(model.object.matrixWorld) : model.box,
      );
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
    this.isolated = isolated;
    for (const id of this.models.keys()) {
      const ids = this.selectedIds(id, mask);
      this.selected.set(id, new Set(ids));
      this.tiers.select(id, ids, isolated);
    }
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
          const hidden = this.tiers.hidden(id);
          if (hidden.length) await model.setVisible(hidden, false);
        }
        this.update();
      })
      .catch((error) => {
        if (this.active) this.progress.diagnostics.push(String(error));
      });
  }
  async pick(canvas: HTMLCanvasElement, x: number, y: number) {
    const box = canvas.getBoundingClientRect(),
      ray = new Raycaster();
    ray.setFromCamera(
      new Vector2(
        ((x - box.left) * 2) / box.width - 1,
        1 - ((y - box.top) * 2) / box.height,
      ),
      this.camera,
    );
    let best = this.tiers.pick(ray);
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
  async dispose(graphicsLost = false) {
    this.controller.abort();
    for (const release of this.visualListeners.values()) release();
    this.visualListeners.clear();
    this.tiers.dispose();
    this.current?.stop("工程已关闭");
    if (!graphicsLost) {
      await this.task;
      await this.selection;
      await this.updates;
    }
    for (const model of this.models.values()) model.object.removeFromParent();
    this.models.clear();
    await this.manager.dispose();
    await this.writes;
    await this.cache.close();
  }
}
