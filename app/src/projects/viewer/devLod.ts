import * as THREE from "three";
import {
  chooseDeviceLod,
  type DeviceLod,
} from "@gim/gim-primitives/geometry/browseLod.js";
import type { SourceGeometryOccurrence } from "@gim/gim-sdk/geometry";
import type { DevDrawGroup } from "./devDrawGroups";
import type { GeometryIdentity } from "./sceneBinding";

export type RootSet = { path: string; roots: SourceGeometryOccurrence[] };
export class MobileLodView {
  readonly frustum: THREE.Frustum;
  readonly eye: THREE.Vector3;
  private clip: THREE.Matrix4;
  private point = new THREE.Vector3();
  constructor(
    camera: THREE.Camera,
    private width: number,
    private height: number,
  ) {
    camera.updateMatrixWorld(true);
    this.clip = new THREE.Matrix4().multiplyMatrices(
      camera.projectionMatrix,
      camera.matrixWorldInverse,
    );
    this.frustum = new THREE.Frustum().setFromProjectionMatrix(this.clip);
    this.eye = camera.getWorldPosition(new THREE.Vector3());
  }
  level(previous: DeviceLod, box: THREE.Box3): 0 | 1 {
    if (!this.frustum.intersectsBox(box)) return 0;
    if (box.containsPoint(this.eye))
      return chooseDeviceLod(previous, true, Math.max(this.width, this.height));
    let left = Infinity,
      right = -Infinity,
      top = -Infinity,
      bottom = Infinity;
    for (const x of [box.min.x, box.max.x])
      for (const y of [box.min.y, box.max.y])
        for (const z of [box.min.z, box.max.z]) {
          const p = this.point.set(x, y, z).applyMatrix4(this.clip);
          left = Math.min(left, p.x);
          right = Math.max(right, p.x);
          top = Math.max(top, p.y);
          bottom = Math.min(bottom, p.y);
        }
    return chooseDeviceLod(
      previous,
      true,
      Math.max(
        ((right - left) * this.width) / 2,
        ((top - bottom) * this.height) / 2,
      ),
    );
  }
}

type Upper = {
  path: string;
  lod: 1 | 2;
  draw: DevDrawGroup;
  roots: Set<string>;
};
type DetailJob = { set: RootSet; lod: 1 | 2 };
type Base = { set: RootSet; draw?: DevDrawGroup };

/** Base groups survive all refinements. Never hide an occurrence until its new representation exists. */
export class DevLodState {
  private bases = new Map<string, Base>();
  private upper = new Map<string, Upper>();
  private active = new Map<string, Upper>();
  private desired = new Map<string, 1 | 2>();
  private pins = new Set<string>();
  private jobs = new Map<string, DetailJob>();
  private view?: MobileLodView;
  private refining = true;
  private box = new THREE.Box3();
  private match: (id: GeometryIdentity) => boolean = () => false;
  private isolated = false;
  constructor(private parent: THREE.Group) {}
  addBase(set: RootSet, draw?: DevDrawGroup) {
    this.bases.set(set.path, { set, draw });
    this.evaluate({ set, draw });
  }
  camera(view: MobileLodView) {
    this.view = view;
    this.parent.updateWorldMatrix(true, false);
    return this.evaluateBases();
  }
  fine(roots: ReadonlySet<string>) {
    this.pins = new Set(roots);
    return this.evaluateBases();
  }
  setRefining(refining: boolean) {
    if (this.refining === refining) return false;
    this.refining = refining;
    return this.evaluateBases();
  }
  private evaluateBases() {
    let changed = false;
    for (const base of this.bases.values())
      changed = this.evaluate(base) || changed;
    return changed;
  }
  private evaluate({ set, draw }: Base) {
    let changed = false;
    for (const { id } of set.roots) {
      const bounds = draw?.rootBounds.get(id);
      const previous = this.desired.get(id) ?? 0;
      const level = !this.refining
        ? 0
        : this.pins.has(id)
          ? 2
          : (bounds &&
              this.view?.level(
                previous,
                this.box.copy(bounds).applyMatrix4(this.parent.matrixWorld),
              )) ||
            0;
      if (level === previous) continue;
      const active = this.active.get(id);
      this.setDesired(set, id, level);
      changed ||= active !== this.active.get(id);
    }
    if (changed) this.sync(set.path);
    return changed;
  }
  private setDesired(set: RootSet, id: string, level: 0 | 1 | 2) {
    if (level === 1 && this.active.get(id)?.lod === 2) this.active.delete(id);
    if (!level) {
      this.desired.delete(id);
      this.active.delete(id);
      return;
    }
    this.desired.set(id, level);
    const key = JSON.stringify([set.path, level]),
      existing = this.upper.get(key);
    if (existing?.roots.has(id)) this.active.set(id, existing);
    else this.jobs.set(key, { set, lod: level });
  }
  take(fineOnly: boolean) {
    for (const [key, job] of this.jobs) {
      if (fineOnly && job.lod !== 2) continue;
      this.jobs.delete(key);
      if (
        this.targets(job.set, job.lod).some(
          (r) => this.active.get(r.id)?.lod !== job.lod,
        )
      )
        return job;
    }
  }
  get pending() {
    return this.jobs.size > 0;
  }
  targets(set: RootSet, lod: 1 | 2) {
    return set.roots.filter((r) => this.desired.get(r.id) === lod);
  }
  install(
    set: RootSet,
    lod: 1 | 2,
    draw: DevDrawGroup,
    represented: Iterable<string> = draw.rootBounds.keys(),
  ) {
    const key = JSON.stringify([set.path, lod]),
      old = this.upper.get(key);
    if (old) {
      for (const id of old.roots)
        if (this.active.get(id) === old) this.active.delete(id);
      old.draw.dispose();
    }
    const group = {
      path: set.path,
      lod,
      draw,
      roots: new Set(represented),
    };
    this.parent.add(draw.object);
    this.upper.set(key, group);
    for (const id of group.roots)
      if (this.desired.get(id) === lod) this.active.set(id, group);
    this.sync(set.path);
  }
  private sync(path: string) {
    this.bases
      .get(path)
      ?.draw?.update(this.match, this.isolated, (id) => !this.active.has(id));
    for (const level of [1, 2]) {
      const key = JSON.stringify([path, level]),
        group = this.upper.get(key);
      if (!group) continue;
      if (
        !Array.from(group.roots).some((id) => this.active.get(id) === group)
      ) {
        group.draw.dispose();
        this.upper.delete(key);
      } else
        group.draw.update(
          this.match,
          this.isolated,
          (id) => this.active.get(id) === group,
        );
    }
  }
  select(match: (id: GeometryIdentity) => boolean, isolated: boolean) {
    this.match = match;
    this.isolated = isolated;
    for (const path of this.bases.keys()) this.sync(path);
  }
  counts() {
    let l1 = 0,
      l2 = 0;
    for (const group of this.active.values())
      if (group.lod === 2) l2++;
      else l1++;
    return { l1, l2 };
  }
  selectedBounds(out: THREE.Box3) {
    for (const { draw } of this.bases.values())
      draw?.selectedBounds(
        (id) => !this.active.has(id.root) && this.match(id),
        out,
      );
    for (const group of this.upper.values())
      group.draw.selectedBounds(
        (id) => this.active.get(id.root) === group && this.match(id),
        out,
      );
  }
  *draws() {
    for (const { draw } of this.bases.values()) if (draw) yield draw;
    for (const { draw } of this.upper.values()) yield draw;
  }
  dispose() {
    for (const { draw } of this.upper.values()) draw.dispose();
    this.upper.clear();
    this.active.clear();
    this.desired.clear();
    this.jobs.clear();
    this.bases.clear();
  }
}
