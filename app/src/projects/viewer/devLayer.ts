import * as THREE from "three";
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

type RootSet = { path: string; roots: SourceGeometryOccurrence[] };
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
  empty: number;
  diagnostics: string[];
}

export class DevLayer {
  readonly object = new THREE.Group();
  private worker: DevWorker;
  private loaded = new Map<string, ActiveGroup>();
  private readonly byPath = new Map<string, RootSet>();
  private queue: RootSet[];
  private pending = new Map<string, GeometryLod>();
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
    for (const group of this.loaded.values())
      group.draw.update(match, isolated);
  }
  requestDetail(root: string) {
    for (const [path, set] of this.byPath)
      if (set.roots.some((r) => r.id === root)) this.request(path, 1);
  }
  private request(path: string, lod: GeometryLod) {
    if (this.loaded.get(path)?.lod === lod || this.pending.get(path) === lod)
      return;
    this.pending.set(path, lod);
    if (this.started) this.resume();
  }
  private resume() {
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
    try {
      while (this.active) {
        const task = this.queue.shift();
        if (task) await this.schedule(task, 0, true);
        else {
          const update = this.pending.entries().next().value;
          if (!update) break;
          this.pending.delete(update[0]);
          await this.schedule(this.byPath.get(update[0])!, update[1], false);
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
  private schedule(set: RootSet, lod: GeometryLod, base: boolean) {
    return this.activity.run(async () => {
      if (this.active) await this.publish(set, lod, base);
    });
  }
  private async publish(set: RootSet, lod: GeometryLod, base: boolean) {
    try {
      const available = await systemMemoryBytes();
      if (!this.active) return;
      const { template, cached } = await this.worker.compile(
        set.path,
        lod,
        available,
      );
      const drawMemory = await systemMemoryBytes();
      await this.activity.wait();
      if (!this.active) return;
      this.progress.templates++;
      if (cached) this.progress.cached++;
      this.admit(set, template, base, drawMemory);
    } catch (error) {
      if (this.active && base) {
        this.progress.incomplete += set.roots.length;
        if (this.progress.diagnostics.length < 60)
          this.progress.diagnostics.push(set.path + " · " + String(error));
      }
    } finally {
      if (this.active && base) {
        this.progress.processed += set.roots.length;
        this.changed("status");
      }
    }
  }
  private admit(
    set: RootSet,
    template: DevTemplate,
    base: boolean,
    available: number | null,
  ) {
    const previous = this.loaded.get(set.path);
    const count = set.roots.length;
    const instances = template.parts.length * count * 96;
    const heap = heapHeadroom();
    if (
      (available != null && template.bytes + instances > available) ||
      (heap != null && instances > heap)
    ) {
      if (base) this.progress.deferred += count;
      return;
    }
    if (base) this.recordCoverage(template, count);
    if (!template.parts.length) return;
    const draw = new DevDrawGroup(template, set.roots, this.maxTextureSize);
    draw.update(this.match, this.isolated);
    previous?.draw.dispose();
    this.object.add(draw.object);
    this.loaded.set(set.path, { draw, lod: template.lod });
    if (!previous) this.progress.visible += count;
    if (template.lod === 1 && previous?.lod !== 1)
      this.progress.detailed += count;
    this.changed("geometry");
  }
  private recordCoverage(template: DevTemplate, count: number) {
    if (template.memoryDeferred) this.progress.deferred += count;
    if (template.missing) this.progress.incomplete += count;
    else if (!template.parts.length && !template.memoryDeferred)
      this.progress.empty += count;
    if (template.parts.some((part) => part.approximated))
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
    for (const group of this.loaded.values())
      b.union(
        temp.copy(group.draw.bounds).applyMatrix4(this.object.matrixWorld),
      );
    return b;
  }
  selectedBounds() {
    const bounds = new THREE.Box3();
    for (const group of this.loaded.values())
      group.draw.selectedBounds(this.match, bounds);
    return bounds;
  }
  pick(ray: THREE.Raycaster) {
    let best: ReturnType<DevDrawGroup["pick"]>;
    for (const { draw } of this.loaded.values()) {
      const current = draw.pick(ray);
      if (current && (!best || current.distance < best.distance))
        best = current;
    }
    return best;
  }
  dispose() {
    this.active = false;
    this.queue = [];
    this.pending.clear();
    this.worker.dispose();
    for (const group of this.loaded.values()) group.draw.dispose();
    this.loaded.clear();
    this.object.removeFromParent();
  }
}
