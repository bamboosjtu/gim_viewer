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
import { systemMemoryBytes } from "../../native/projectSource";
import { heapHeadroom } from "../modelMemory";
import type { DevTemplate } from "../geometry/devTemplate";
import { DevDrawGroup } from "./devDrawGroups";
import type { GeometryIdentity } from "./sceneBinding";
import type { WorkActivity } from "./workActivity";
import { DevLodState, type MobileLodView, type RootSet } from "./devLod";

type ActiveGroup = { draw: DevDrawGroup; lod: GeometryLod };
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
  private readonly lods = new DevLodState(this.object);
  private active = true;
  private started = false;
  private busy = false;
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
  start() {
    if (this.started) return;
    this.started = true;
    this.resume();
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
  private resume() {
    if (!this.queue.length && !this.lods.pending) return;
    this.run().catch((error) => {
      if (!this.active) return;
      this.progress.diagnostics.push(String(error));
      this.changed("status");
    });
  }
  private async run() {
    if (this.busy || !this.active) return;
    this.busy = true;
    let lastYield = performance.now();
    let lastWasBase = false;
    try {
      while (this.active) {
        const upper =
          this.lods.take(true) ??
          (lastWasBase || !this.queue.length
            ? this.lods.take(false)
            : undefined);
        if (upper) {
          lastWasBase = false;
          await this.schedule(upper.set, upper.lod, false);
        } else {
          const task = this.queue.shift();
          if (!task) break;
          lastWasBase = true;
          await this.schedule(task, 0, true);
        }
        if (performance.now() - lastYield > 12) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
          lastYield = performance.now();
        }
      }
    } finally {
      this.busy = false;
      if (this.active) this.changed("settled");
    }
  }
  private async schedule(set: RootSet, lod: GeometryLod, base: boolean) {
    await this.activity.wait();
    if (this.active) await this.publish(set, lod, base);
  }
  private async publish(set: RootSet, lod: GeometryLod, base: boolean) {
    try {
      this.progress.current = { path: set.path, lod };
      this.changed("status");
      const available = await systemMemoryBytes();
      if (!this.active) return;
      const { template, cached } = await this.worker.compile(
        set.path,
        lod,
        available,
      );
      await this.activity.run(async () => {
        if (!this.active) return;
        const drawMemory = await systemMemoryBytes();
        if (!this.active) return;
        if (base) {
          this.progress.templates++;
          if (cached) this.progress.cached++;
        }
        this.admit(set, template, drawMemory);
      });
    } catch (error) {
      if (this.active) {
        if (base) {
          this.progress.incomplete += set.roots.length;
          this.lods.addBase(set);
        }
        if (this.progress.diagnostics.length < 60)
          this.progress.diagnostics.push(set.path + " · " + String(error));
      }
    } finally {
      this.progress.current = undefined;
      if (this.active) {
        if (base) this.progress.processed += set.roots.length;
        this.changed("status");
      }
    }
  }
  private admit(set: RootSet, template: DevTemplate, available: number | null) {
    const lod = template.lod;
    const roots = lod === 0 ? set.roots : this.lods.targets(set, lod);
    const count = roots.length;
    if (!count) return;
    const instances = template.parts.length * count * 96;
    const heap = heapHeadroom();
    if (
      (available != null && template.bytes + instances > available) ||
      (heap != null && instances > heap)
    ) {
      if (lod === 0) {
        this.progress.deferred += count;
        this.lods.addBase(set);
      }
      return;
    }
    if (lod === 0) this.recordCoverage(template, count);
    if (!template.parts.length) {
      if (lod === 0) this.lods.addBase(set);
      else if (!template.missing && !template.memoryDeferred) {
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
    draw.freezePlacement();
    if (lod !== 0) {
      this.lods.install(set, lod, draw);
      this.refreshLevels();
      this.changed("geometry");
      return;
    }
    draw.update(this.match, this.isolated);
    this.object.add(draw.object);
    this.loaded.set(set.path, { draw, lod: template.lod });
    this.progress.visible += count;
    this.lods.addBase(set, draw);
    this.changed("geometry");
  }
  private recordCoverage(template: DevTemplate, count: number) {
    if (template.memoryDeferred) this.progress.deferred += count;
    if (template.missing) this.progress.incomplete += count;
    else if (!template.parts.length && !template.memoryDeferred)
      this.progress.empty += count;
    if (
      template.omittedSmall ||
      template.parts.some((part) => part.approximated)
    )
      this.progress.approximated += count;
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
    this.queue = [];
    this.lods.dispose();
    this.worker.dispose();
    for (const group of this.loaded.values()) group.draw.dispose();
    this.loaded.clear();
    this.object.removeFromParent();
  }
}
