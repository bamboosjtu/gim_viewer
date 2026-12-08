import * as THREE from "three";
import { freezeContainerLocalMatrix } from "@gim/gim-primitives/geometry/renderDemand.js";
import type {
  SourceGeometryOccurrence,
  GeometryLod,
} from "@gim/gim-sdk/geometry";
import type {
  SourceEntry,
  MobileSourceSession,
} from "../../native/projectSource";
import { DevWorker } from "../geometry/devWorker";
import { DEV_BUILD_WINDOW } from "../geometry/devWorkerProtocol";
import { systemMemoryBytes } from "../../native/projectSource";
import { heapHeadroom, ModelMemoryError } from "../modelMemory";
import type { DevTemplate } from "../geometry/devTemplate";
import { DevDrawGroup } from "./devDrawGroups";
import type { GeometryIdentity } from "./sceneBinding";
import type { WorkActivity } from "./workActivity";
import { DevLodState, type MobileLodView, type RootSet } from "./devLod";

type ActiveGroup = { draw: DevDrawGroup; lod: GeometryLod };
type BaseCoverage = Pick<DevProgress, "incomplete" | "empty" | "approximated">;
type DevJob = { set: RootSet; lod: GeometryLod; initial: boolean };
export interface DevProgress {
  expected: number;
  processed: number;
  templates: number;
  cached: number;
  visible: number;
  incomplete: number;
  deferred: number;
  approximated: number;
  detailed: number;
  lod1?: number;
  lod2?: number;
  current?: { path: string; lod: GeometryLod };
  empty: number;
  diagnostics: string[];
}

export class DevLayer {
  readonly object = new THREE.Group();
  private worker: DevWorker;
  private loaded = new Map<string, ActiveGroup>();
  private readonly byPath = new Map<string, RootSet>();
  private queue: RootSet[];
  private readonly deferred = new Map<RootSet, number>();
  private readonly retries = new Set<RootSet>();
  private readonly countedTemplates = new Set<RootSet>();
  private readonly baseCoverage = new Map<RootSet, BaseCoverage>();
  private readonly lods = new DevLodState(this.object);
  private active = true;
  private started = false;
  private readonly inFlight = new Set<DevJob>();
  private lastWasBase = false;
  private placementReady?: Promise<void>;
  private releasePlacement?: () => void;
  private deferBaseTail = false;
  private baseStarted = false;
  private readonly translation = new THREE.Box3();
  private match: (identity: GeometryIdentity) => boolean = () => false;
  private isolated = false;
  readonly progress: DevProgress;

  constructor(
    roots: SourceGeometryOccurrence[],
    entries: SourceEntry[],
    session: MobileSourceSession,
    private readonly activity: WorkActivity,
    private changed: (event: "geometry" | "status" | "settled") => void,
    private maxTextureSize: number,
  ) {
    for (const root of roots) {
      const set = this.byPath.get(root.devPath) ?? {
        path: root.devPath,
        roots: [],
      };
      set.roots.push(root);
      this.byPath.set(root.devPath, set);
      this.translation.expandByPoint(
        new THREE.Vector3().fromArray(root.placementMatrix, 12),
      );
    }
    const center = this.translation.getCenter(new THREE.Vector3());
    const distance = ({ roots: [r] }: RootSet) =>
      center.distanceToSquared(
        new THREE.Vector3().fromArray(r.placementMatrix, 12),
      );
    this.queue = [...this.byPath.values()].sort(
      (a, b) => distance(a) - distance(b),
    );
    this.progress = {
      expected: roots.length,
      processed: 0,
      templates: 0,
      cached: 0,
      visible: 0,
      incomplete: 0,
      deferred: 0,
      approximated: 0,
      detailed: 0,
      empty: 0,
      diagnostics: [],
    };
    this.worker = new DevWorker(session, entries);
    this.object.rotation.x = -Math.PI / 2;
    this.object.scale.setScalar(0.001);
    freezeContainerLocalMatrix(this.object);
  }
  start(waitForAnchor = false, deferTail = false) {
    if (this.started) return;
    this.started = true;
    if (waitForAnchor)
      this.placementReady = new Promise<void>((release) => {
        this.releasePlacement = release;
      });
    this.deferBaseTail = deferTail;
    this.resume();
  }
  allowPlacement() {
    this.releasePlacement?.();
    this.releasePlacement = undefined;
    this.placementReady = undefined;
  }
  continueLoading() {
    this.deferBaseTail = false;
    if (this.started) this.resume();
  }
  retryDeferred(available?: number) {
    if (!this.active || !this.started || !this.deferred.size) return;
    const offered =
      available === undefined
        ? Infinity
        : Math.min(available, heapHeadroom() ?? Infinity);
    for (const [set, retryAt] of this.deferred)
      if (!this.isRunning(set, 0) && offered >= retryAt) this.retries.add(set);
    this.resume();
  }
  setMemoryPressure(pressure: boolean) {
    const changed = this.lods.setRefining(!pressure);
    this.refreshLevels();
    if (pressure) this.worker.trimCache();
    if (changed) this.changed("geometry");
    if (!pressure && this.started) this.resume();
  }
  setAnchor(anchor: THREE.Matrix4) {
    this.object.updateMatrix();
    this.object.matrix.premultiply(anchor);
    this.object.matrixAutoUpdate = false;
    this.object.matrixWorldNeedsUpdate = true;
  }
  select(match: (identity: GeometryIdentity) => boolean, isolated: boolean) {
    this.match = match;
    this.isolated = isolated;
    this.lods.select(match, isolated);
  }
  requestFine(roots: ReadonlySet<string>) {
    if (roots.size) {
      const prioritized = this.queue.filter((set) =>
        set.roots.some((r) => roots.has(r.id)),
      );
      const priority = new Set(prioritized);
      this.queue = [
        ...prioritized,
        ...this.queue.filter((set) => !priority.has(set)),
      ];
    }
    const changed = this.lods.fine(roots);
    this.refreshLevels();
    if (changed) this.changed("geometry");
    if (this.started) this.resume();
  }
  camera(view: MobileLodView) {
    const changed = this.lods.camera(view);
    this.refreshLevels();
    if (changed) this.changed("geometry");
    if (this.started) this.resume();
  }
  private refreshLevels() {
    const { l1, l2 } = this.lods.counts();
    this.progress.lod1 = l1;
    this.progress.lod2 = l2;
    this.progress.detailed = l1 + l2;
  }
  private isRunning(set: RootSet, lod: GeometryLod) {
    for (const job of this.inFlight)
      if (job.set === set && job.lod === lod) return true;
    return false;
  }
  private takeJob(): DevJob | undefined {
    const baseAllowed = !this.deferBaseTail || !this.baseStarted;
    const pendingBase = baseAllowed && (this.queue.length || this.retries.size);
    const upper =
      this.lods.take(true) ??
      (this.lastWasBase || !pendingBase ? this.lods.take(false) : undefined);
    if (upper) {
      this.lastWasBase = false;
      return { ...upper, initial: false };
    }
    if (!pendingBase) return;
    const initial = this.queue.shift();
    const set = initial ?? this.retries.values().next().value;
    if (!set) return;
    this.retries.delete(set);
    this.baseStarted = true;
    this.lastWasBase = true;
    return { set, lod: 0, initial: initial !== undefined };
  }
  private resume() {
    const window = this.deferBaseTail ? 1 : DEV_BUILD_WINDOW;
    while (this.active && this.inFlight.size < window) {
      const job = this.takeJob();
      if (!job) break;
      if (this.isRunning(job.set, job.lod)) continue;
      this.inFlight.add(job);
      this.schedule(job).catch((error: unknown) => {
        if (this.active) {
          this.progress.diagnostics.push(String(error));
          this.changed("status");
        }
      });
    }
  }
  private async schedule(job: DevJob) {
    await this.activity.wait();
    try {
      if (this.active) await this.publish(job);
    } finally {
      this.inFlight.delete(job);
      const next = this.inFlight.values().next().value;
      this.progress.current = next && { path: next.set.path, lod: next.lod };
      if (this.active) {
        this.changed("status");
        this.resume();
        if (!this.inFlight.size) this.changed("settled");
      }
    }
  }
  private async publish({ set, lod, initial }: DevJob) {
    let available: number | null = null;
    try {
      this.progress.current = { path: set.path, lod };
      this.changed("status");
      available = await systemMemoryBytes();
      if (!this.active) return;
      const { template, cached } = await this.worker.compile(
        set.path,
        lod,
        available,
      );
      // Wait outside the shared publication queue. The first IFC mount owns the anchor.
      await this.placementReady;
      if (!this.active) return;
      await this.activity.run(async () => {
        if (!this.active) return;
        const drawMemory = await systemMemoryBytes();
        if (!this.active) return;
        if (lod === 0 && !this.countedTemplates.has(set)) {
          this.countedTemplates.add(set);
          this.progress.templates++;
          if (cached) this.progress.cached++;
        }
        this.admit(set, template, drawMemory);
      });
    } catch (error) {
      if (this.active) {
        if (lod === 0) {
          if (error instanceof ModelMemoryError) this.defer(set, available);
          else this.failBase(set);
        }
        if (this.progress.diagnostics.length < 60)
          this.progress.diagnostics.push(set.path + " · " + String(error));
      }
    } finally {
      if (this.active) {
        if (initial) this.progress.processed += set.roots.length;
      }
    }
  }
  private defer(set: RootSet, available: number | null, heap = heapHeadroom()) {
    const headroom = Math.min(available ?? Infinity, heap ?? Infinity);
    // Require a meaningful increase before rebuilding an already deferred template.
    const retryAt = headroom + Math.max(8 * 1024 * 1024, headroom / 8);
    if (!this.deferred.has(set)) this.progress.deferred += set.roots.length;
    this.deferred.set(set, retryAt);
    if (!this.loaded.has(set.path)) this.lods.addBase(set);
  }
  private settleDeferred(set: RootSet) {
    if (this.deferred.delete(set)) this.progress.deferred -= set.roots.length;
    this.retries.delete(set);
  }
  private failBase(set: RootSet) {
    this.settleDeferred(set);
    const previous = this.baseCoverage.get(set);
    this.setCoverage(set, {
      approximated: previous?.approximated ?? 0,
      empty: 0,
      incomplete: set.roots.length,
    });
    if (!this.loaded.has(set.path)) this.lods.addBase(set);
  }
  private admit(set: RootSet, template: DevTemplate, available: number | null) {
    const lod = template.lod;
    const roots = lod === 0 ? set.roots : this.lods.targets(set, lod);
    const count = roots.length;
    if (!count) return;
    // A template is shared by these occurrences. Its bounds only describe
    // the parts it produced and cannot prove a complete root replacement.
    if (
      lod !== 0 &&
      (template.missing || template.retryable || template.memoryDeferred)
    ) {
      this.recordDiagnostics(template);
      return;
    }
    const instances = template.parts.length * count * 96;
    const heap = heapHeadroom();
    if (
      (available != null && template.bytes + instances > available) ||
      (heap != null && instances > heap)
    ) {
      if (lod === 0) this.defer(set, available, heap);
      return;
    }
    if (lod === 0 && template.memoryDeferred) {
      this.defer(set, available, heap);
      if (this.loaded.has(set.path)) return;
    }
    if (lod === 0 && template.retryable && this.loaded.has(set.path)) {
      this.failBase(set);
      this.recordDiagnostics(template);
      return;
    }
    if (!template.parts.length) {
      if (lod === 0) this.publishBase(set, template);
      else {
        const empty = new DevDrawGroup(template, [], this.maxTextureSize);
        this.lods.install(
          set,
          lod,
          empty,
          roots.map((r) => r.id),
        );
        this.refreshLevels();
        this.changed("geometry");
      }
      return;
    }
    const draw = new DevDrawGroup(template, roots, this.maxTextureSize);
    if (import.meta.env.VITE_GIM_GPU_DIAGNOSTICS === "1")
      draw.object.userData.gpuSource = "dev-l" + lod;
    draw.freezePlacement();
    if (lod !== 0) {
      this.lods.install(set, lod, draw);
      this.refreshLevels();
      this.changed("geometry");
      return;
    }
    this.publishBase(set, template, draw);
  }
  private publishBase(
    set: RootSet,
    template: DevTemplate,
    draw?: DevDrawGroup,
  ) {
    const old = this.loaded.get(set.path);
    const count = set.roots.length;
    // A retry that found a source failure must preserve an already usable part.
    if (!draw && old && template.missing) {
      this.settleDeferred(set);
      const coverage = this.baseCoverage.get(set);
      if (coverage) this.setCoverage(set, { ...coverage, incomplete: count });
      this.recordDiagnostics(template);
      return;
    }
    if (draw) {
      draw.update(this.match, this.isolated);
      this.object.add(draw.object);
      this.loaded.set(set.path, { draw, lod: 0 });
      if (!old) this.progress.visible += count;
    } else if (old) {
      this.loaded.delete(set.path);
      this.progress.visible -= count;
    }
    old?.draw.dispose();
    this.lods.addBase(set, draw);
    if (!template.memoryDeferred) this.settleDeferred(set);
    this.recordCoverage(set, template);
    if (draw || old) this.changed("geometry");
  }
  private setCoverage(set: RootSet, coverage: BaseCoverage) {
    const old = this.baseCoverage.get(set);
    for (const key of ["incomplete", "empty", "approximated"] as const)
      this.progress[key] += coverage[key] - (old?.[key] ?? 0);
    this.baseCoverage.set(set, coverage);
  }
  private recordCoverage(set: RootSet, template: DevTemplate) {
    const count = set.roots.length;
    this.setCoverage(set, {
      incomplete: template.missing ? count : 0,
      empty:
        !template.parts.length && !template.missing && !template.memoryDeferred
          ? count
          : 0,
      approximated:
        template.omittedSmall ||
        template.parts.some((part) => part.approximated)
          ? count
          : 0,
    });
    this.recordDiagnostics(template);
  }
  private recordDiagnostics(template: DevTemplate) {
    this.progress.diagnostics.push(
      ...template.diagnostics.slice(
        0,
        Math.max(0, 60 - this.progress.diagnostics.length),
      ),
    );
  }
  bounds() {
    const b = new THREE.Box3(),
      temp = new THREE.Box3();
    this.object.updateWorldMatrix(true, false);
    if (
      this.progress.processed < this.progress.expected &&
      !this.translation.isEmpty()
    )
      b.union(
        temp.copy(this.translation).applyMatrix4(this.object.matrixWorld),
      );
    for (const group of this.loaded.values())
      b.union(
        temp.copy(group.draw.bounds).applyMatrix4(this.object.matrixWorld),
      );
    return b;
  }
  selectedBounds() {
    const bounds = new THREE.Box3();
    this.lods.selectedBounds(bounds);
    return bounds;
  }
  pick(ray: THREE.Raycaster) {
    let best: ReturnType<DevDrawGroup["pick"]>;
    for (const draw of this.lods.draws()) {
      const current = draw.pick(ray);
      if (current && (!best || current.distance < best.distance))
        best = current;
    }
    return best;
  }
  dispose() {
    this.active = false;
    this.allowPlacement();
    this.continueLoading();
    this.queue = [];
    this.deferred.clear();
    this.retries.clear();
    this.countedTemplates.clear();
    this.baseCoverage.clear();
    this.lods.dispose();
    this.worker.dispose();
    for (const group of this.loaded.values()) group.draw.dispose();
    this.loaded.clear();
    this.object.removeFromParent();
  }
}
