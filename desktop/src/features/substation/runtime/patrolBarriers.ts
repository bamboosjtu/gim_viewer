import { Vector3, type Box3 } from 'three';
import {
  barrierSection,
  crossBarrier,
  type BarrierSection,
  type PlacedAsset,
} from '@gim/patrol-core/collision';
import {
  isPatrolRailing,
  patrolProfile,
  type PatrolPose,
  type PatrolSource,
  type StepResult,
} from '@gim/patrol-core/navigation';
import type { DoorMotionDescriptor } from '@gim/patrol-core/doors';

type Nearby = (box: Box3) => ReadonlyMap<string, PlacedAsset>;
type Stand = (p: Vector3) => StepResult;

function crossesOpenLeaf(feet: Vector3, section: BarrierSection, door: DoorMotionDescriptor) {
  const hinge = new Vector3(...door.hingePosition);
  if (Math.abs(feet.z - hinge.z) > patrolProfile.stepUp + 0.15) return false;
  const along = new Vector3(...door.closedTip).sub(hinge).setZ(0);
  const length = along.length();
  if (!length) return false;
  along.divideScalar(length);
  const normal = new Vector3(-along.y, along.x, 0),
    facing = section.direction.dot(normal);
  if (Math.abs(facing) < 0.5) return false;
  const distance = hinge.clone().sub(feet).dot(normal) / facing;
  if (distance < section.near - 0.15 || distance > section.far + 0.15) return false;
  const offset = feet.clone().addScaledVector(section.direction, distance).sub(hinge).dot(along);
  return offset >= -0.015 && offset <= length + 0.015;
}

export class PatrolBarriers {
  private rails = new Set<string>();
  private screens = new Set<string>();
  constructor(
    private nearby: Nearby,
    private stand: Stand,
  ) {}
  add(source: Pick<PatrolSource, 'id' | 'sourceIdentity' | 'windowRole'>) {
    const address = source.sourceIdentity;
    if (address && isPatrolRailing(address.ifcType ?? '', address.name ?? ''))
      this.rails.add(source.id);
    if (source.windowRole === 'window-frame') this.screens.add(source.id);
  }
  clear() {
    this.rails.clear();
    this.screens.clear();
  }
  isRailing(id: string) {
    return this.rails.has(id);
  }
  railTarget(row: PlacedAsset, pose: PatrolPose) {
    if (!this.rails.has(row.id) || Math.abs(pose.pitch) > 1.35) return;
    return barrierSection(row, pose.feet, pose.yaw);
  }
  private land(feet: Vector3, cut: BarrierSection, drop?: number) {
    return crossBarrier(
      feet,
      cut,
      this.nearby,
      (p) => {
        const result = this.stand(p);
        return 'feet' in result ? result : undefined;
      },
      drop,
    );
  }
  crossRail(row: PlacedAsset, pose: PatrolPose) {
    const section = this.railTarget(row, pose);
    const next = section && this.land(pose.feet, section);
    return next && { ...pose, ...next };
  }
  /** Only a low screen in the swept opening of an already opened leaf gets automatic passage. */
  throughDoor(
    row: PlacedAsset,
    from: Vector3,
    to: Vector3,
    openLeaves: Iterable<DoorMotionDescriptor>,
  ) {
    if (!this.screens.has(row.id) && !this.rails.has(row.id)) return;
    const dx = to.x - from.x,
      dy = to.y - from.y;
    if (Math.abs(dx) + Math.abs(dy) < 1e-7) return;
    const section = barrierSection(row, from, Math.atan2(dx, dy));
    if (!section || section.crest - from.z > 1.25) return;
    for (const door of openLeaves)
      if (crossesOpenLeaf(from, section, door))
        return this.land(from, section, patrolProfile.stepDown);
  }
}
