import * as T from 'three';
import { buildPatrolAsset, solvePatrolStep, type PlacedAsset } from '@gim/patrol-core/collision';
import {
  walkStep,
  patrolProfile as body,
  ifcWalkRole,
  type PatrolPart,
} from '@gim/patrol-core/navigation';
import { RANGE, type SceneSource } from '../shared/stationScene.js';
import type { DrawBlock, StationPick } from './stationPick.js';
import type { StationDoor } from './stationDoor.js';

export const toWalk = new T.Matrix4().makeRotationX(Math.PI / 2);
export const toView = toWalk.clone().invert();
function walkPoint(v: T.Vector3) {
  return new T.Vector3(v.x, -v.z, v.y);
}
export type Roles = Map<string, Map<number, string>>;
function role(s: SceneSource, roles: Roles) {
  if (s.kind === 'dev') return 'solid';
  return ifcWalkRole(roles.get(s.modelId)?.get(s.expressId) ?? '', s.label ?? '');
}
export function geometryPart(draw: DrawBlock, i: number): PatrolPart {
  const { object, block } = draw,
    g = object.geometry,
    r = block.ranges,
    at = i * RANGE;
  const matrix = object.matrixWorld.clone();
  if (object instanceof T.InstancedMesh) object.getMatrixAt(i, matrix);
  const positions = new Float32Array(r[at + 9] * 3),
    indices = new Uint32Array(r[at + 7]);
  const v = new T.Vector3();
  for (let j = 0; j < positions.length; j += 3)
    v.fromBufferAttribute(g.attributes.position, r[at + 8] + j / 3).toArray(positions, j);
  for (let j = 0; j < indices.length; j++) indices[j] = g.index!.getX(r[at + 6] + j) - r[at + 8];
  return { positions, indices, matrix: matrix.toArray() };
}
export function collisionRow(id: string, part: PatrolPart, kind: string): PlacedAsset {
  const matrix = new T.Matrix4();
  const asset = buildPatrolAsset([
    { ...part, matrix: toWalk.clone().multiply(new T.Matrix4().fromArray(part.matrix)).toArray() },
  ]);
  return {
    id,
    matrix,
    inverse: matrix,
    mirror: false,
    support: ['floor', 'stairs', 'road', 'ground-fitting'].includes(kind),
    stairs: kind === 'stairs',
    groundFitting: kind === 'ground-fitting',
    surfaceOnly: kind === 'road',
    asset,
  };
}
function nearbyPart(draw: DrawBlock, i: number, region: T.Box3) {
  const p = geometryPart(draw, i),
    m = new T.Matrix4().fromArray(p.matrix);
  const tri = new T.Triangle();
  let used = 0;
  for (let j = 0; j < p.indices.length; j += 3) {
    tri.a.fromArray(p.positions, 3 * p.indices[j]).applyMatrix4(m);
    tri.b.fromArray(p.positions, 3 * p.indices[j + 1]).applyMatrix4(m);
    tri.c.fromArray(p.positions, 3 * p.indices[j + 2]).applyMatrix4(m);
    if (!region.intersectsTriangle(tri)) continue;
    p.indices.copyWithin(used, j, j + 3);
    used += 3;
    if (used > 90000) throw Error('附近几何过密，无法确认通行');
  }
  if (used) return { ...p, indices: p.indices.subarray(0, used) };
}
export class StationPatrol {
  private zone = new T.Box3();
  private rows = new Map<string, PlacedAsset>();
  roles: Roles = new Map();
  constructor(
    private draws: DrawBlock[],
    private picker: StationPick,
    private door: StationDoor,
  ) {}
  clear() {
    this.rows.clear();
    this.zone.makeEmpty();
  }
  private rebuild(feet: T.Vector3) {
    this.clear();
    const region = new T.Box3().setFromCenterAndSize(
      feet.clone().add(new T.Vector3(0, 0.8, 0)),
      new T.Vector3(4, 4, 4),
    );
    const box = new T.Box3();
    let triangles = 0,
      scanned = 0;
    for (const draw of this.draws) {
      const b = draw.block;
      if (b.kind === 'line') continue;
      if (b.extent && !box.setFromArray(b.extent).intersectsBox(region)) continue;
      for (const [i, s] of b.sources.entries()) {
        if (this.door.owns(s) || this.picker.masked(s, draw.object)) continue;
        const at = i * RANGE;
        box.min.fromArray(b.ranges, at);
        box.max.fromArray(b.ranges, at + 3);
        if (!box.intersectsBox(region)) continue;
        scanned += b.ranges[at + 7] / 3;
        if (scanned > 300000) throw Error('局部碰撞网格超过预算');
        const part = nearbyPart(draw, i, region);
        if (!part) continue;
        triangles += part.indices.length / 3;
        if (triangles > 30000) throw Error('附近几何过密，无法确认通行');
        const id = String(this.rows.size);
        this.rows.set(id, collisionRow(id, part, role(s, this.roles)));
      }
    }
    this.door.addObstacles(this.rows);
    this.zone.setFromCenterAndSize(feet, new T.Vector3(2, 0.8, 2));
  }
  move(from: T.Vector3, delta: T.Vector3) {
    try {
      if (!this.zone.containsPoint(from)) this.rebuild(from);
      const result = walkStep(
        {
          step: (a, b) => {
            const box = new T.Box3()
              .setFromPoints([a, b])
              .expandByScalar(body.radius + body.stepUp);
            box.max.z += body.height;
            return solvePatrolStep(this.rows, box, a, b);
          },
        },
        walkPoint(from),
        walkPoint(delta),
      );
      if ('feet' in result) return { feet: result.feet.applyMatrix4(toView) };
      return { reason: result.reason };
    } catch (e) {
      this.clear();
      return { reason: e instanceof Error ? e.message : '无法确认通行' };
    }
  }
}
