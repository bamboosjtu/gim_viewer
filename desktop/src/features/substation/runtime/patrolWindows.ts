import { Box3, Matrix4, Vector3 } from 'three';
import {
  windowDestination,
  patrolProfile,
  type PatrolPose,
  type PatrolSource,
} from '@gim/patrol-core/navigation';
import {
  sphereSweepHits,
  visitTriangles,
  supportHeight,
  type PlacedAsset,
} from '@gim/patrol-core/collision';
import type { IfcRegionalRuntime } from '../../../viewer/ifcRegionalRuntime.js';

type Source = Omit<PatrolSource, 'load'>;
type View = { source: Source; placed: PlacedAsset };
type Nearby = (box: Box3) => Map<string, PlacedAsset>;

/** Owns the window and holed-wall representations for one offline patrol scene. */
export class PatrolWindows {
  private views: View[] = [];
  private active = new Map<string, View>();
  private releases: Array<() => void> = [];
  add(source: Source, placed: PlacedAsset) {
    if (source.windowRole && placed.asset.displayParts?.length) this.views.push({ source, placed });
  }
  async activate(
    runtimes: ReadonlyMap<string, IfcRegionalRuntime>,
    signal: AbortSignal,
    check: () => void,
  ) {
    const hosts = new Set<string>(),
      windows: View[] = [];
    for (const view of this.views) {
      check();
      const { source, placed } = view,
        addr = source.sourceIdentity;
      const runtime = addr && runtimes.get(addr.path);
      if (!runtime || !addr?.expressId || !addr.globalId || !addr.ifcType) continue;
      try {
        const release = await runtime.preparePatrolRepresentation(
          {
            expressId: addr.expressId,
            globalId: addr.globalId,
            ifcType: addr.ifcType,
            parts: placed.asset.displayParts!,
            coordinationMatrix: new Matrix4().toArray(),
            geometryMs: 0,
            wasmHeapBytes: 0,
          },
          signal,
          source.windowRole === 'window-host' ? 'window-host' : 'window',
        );
        this.releases.push(release);
        check();
        if (source.windowRole === 'window-host') hosts.add(source.id);
        else if (placed.asset.window) windows.push(view);
      } catch {
        check();
      }
    }
    for (const view of windows) {
      const { id, windowHostId, sourceIdentity } = view.source;
      if (!windowHostId || hosts.has(sourceIdentity!.path + '#' + windowHostId))
        this.active.set(id, view);
    }
  }
  has(id: string) {
    return this.active.has(id);
  }
  aim(id: string, pose: PatrolPose) {
    const window = this.active.get(id)?.placed.asset.window;
    return window && windowDestination(window, pose.feet, pose.yaw, pose.pitch);
  }
  cross(
    id: string,
    pose: PatrolPose,
    nearby: Nearby,
    stand: (p: Vector3) => PatrolPose | undefined,
  ) {
    const target = this.aim(id, pose),
      view = this.active.get(id);
    if (!target || !view) return;
    const { point } = target;
    const column = new Box3(point.clone().setZ(point.z - 0.6), point.clone().setZ(point.z + 0.6));
    const heights = new Set<number>();
    for (const row of nearby(column).values()) {
      if (row.support)
        visitTriangles(row, column, (t) => {
          const z = supportHeight(t, point, 0.6, 0.6, row.stairs);
          if (z !== undefined) heights.add(z);
          return false;
        });
    }
    for (const z of [...heights].sort(
      (a, b) => Math.abs(a - pose.feet.z) - Math.abs(b - pose.feet.z),
    )) {
      const landed = stand(point.clone().setZ(z));
      if (!landed || Math.abs(landed.feet.z - pose.feet.z) > 0.6) continue;
      // The viewpoint crosses at the aperture elevation. A breast wall or a separate
      // louvre below the sill is clear of this sweep. Standing clearance was checked above.
      const window = view.placed.asset.window!;
      const r = Math.min(patrolProfile.radius, window.height / 2 - 0.015);
      const eyeZ = Math.max(
        window.center[2] - window.height / 2 + r,
        Math.min(pose.feet.z + patrolProfile.eyeHeight, window.center[2] + window.height / 2 - r),
      );
      const from = pose.feet.clone().setZ(eyeZ),
        to = landed.feet.clone().setZ(eyeZ);
      const box = new Box3().setFromPoints([from, to]).expandByScalar(r);
      const blocked = [...nearby(box).values()].some(
        (row) => row.id !== id && visitTriangles(row, box, (t) => sphereSweepHits(t, from, to, r)),
      );
      if (!blocked) return landed;
    }
  }
  leave() {
    this.active.clear();
    for (const release of this.releases.splice(0).reverse()) release();
  }
  clear() {
    this.leave();
    this.views = [];
  }
}
