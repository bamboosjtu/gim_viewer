import * as T from 'three';
import { doorTransform, inspectDoorCandidate, type PatrolMeshPart } from '@gim/patrol-core/doors';
import type { PlacedAsset } from '@gim/patrol-core/collision';
import { collisionRow, geometryPart, toWalk, toView, type Roles } from './stationPatrol.js';
import type { DrawBlock, StationPick } from './stationPick.js';
import type { SceneSource } from '../shared/stationScene.js';

function doorPart(d: DrawBlock, i: number): PatrolMeshPart {
  const part = geometryPart(d, i),
    g = d.object.geometry,
    vertices = new Float32Array(part.positions.length * 2);
  const n = new T.Vector3(),
    offset = d.block.ranges[i * 10 + 8];
  for (let k = 0; k < part.positions.length; k += 3) {
    vertices.set(part.positions.subarray(k, k + 3), 2 * k);
    n.fromBufferAttribute(g.attributes.normal, offset + k / 3).toArray(vertices, 2 * k + 3);
  }
  const color = new T.Color();
  if (d.object instanceof T.InstancedMesh) d.object.getColorAt(i, color);
  else color.fromBufferAttribute(g.attributes.color, offset);
  return { matrix: part.matrix, vertices, indices: part.indices, color: [...color.toArray(), 1] };
}
function preview(p: PatrolMeshPart, pose: T.Matrix4) {
  const g = new T.BufferGeometry(),
    v = new Float32Array(p.vertices.length / 2);
  for (let i = 0; i < v.length; i += 3) v.set(p.vertices.subarray(i * 2, i * 2 + 3), i);
  g.setAttribute('position', new T.BufferAttribute(v, 3));
  g.setIndex(new T.BufferAttribute(p.indices, 1));
  g.computeVertexNormals();
  const m = new T.Mesh(
    g,
    new T.MeshPhongMaterial({ side: T.DoubleSide, color: new T.Color().fromArray(p.color) }),
  );
  m.matrixAutoUpdate = false;
  m.matrix.copy(pose);
  m.matrixWorldNeedsUpdate = true;
  return { mesh: m, part: { positions: v, indices: p.indices, matrix: pose.toArray() } };
}
export class StationDoor {
  private source?: Extract<SceneSource, { kind: 'ifc' }>;
  private overlays: ReturnType<typeof preview>[] = [];
  private undo: (() => void)[] = [];
  private doorway = new T.Box3();
  constructor(
    private scene: T.Scene,
    private picker: StationPick,
    private mask: (d: DrawBlock, i: number, undo: (() => void)[]) => void,
  ) {}
  owns(s: SceneSource) {
    return (
      s.kind === 'ifc' &&
      s.modelId === this.source?.modelId &&
      s.expressId === this.source.expressId
    );
  }
  addObstacles(rows: Map<string, PlacedAsset>) {
    for (const [i, item] of this.overlays.entries()) {
      const id = 'door/' + i;
      rows.set(id, collisionRow(id, item.part, 'solid'));
    }
  }
  reset() {
    this.source = undefined;
    for (const f of this.undo) f();
    this.undo = [];
    for (const { mesh } of this.overlays) {
      this.scene.remove(mesh);
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    this.overlays = [];
    this.doorway.makeEmpty();
  }
  toggle(camera: T.PerspectiveCamera, roles: Roles) {
    if (this.source) {
      if (this.doorway.distanceToPoint(camera.position) < 0.45) return '请离开门洞后再关门';
      this.reset();
      return '已关门';
    }
    const hit = this.picker.cast(camera, 0, 0),
      s = hit?.source;
    if (!hit || !s || s.kind !== 'ifc' || hit.point.distanceTo(camera.position) > 4)
      return '请在门前对准门扇';
    const type = roles.get(s.modelId)?.get(s.expressId);
    if (!type || !/^IFCDOOR(STANDARDCASE)?$/.test(type)) return '未识别到可开启的 IFC 门';
    const pieces = this.picker.forSource(s);
    if (!pieces.length || pieces.some((p) => p.draw.block.kind === 'line')) return '门扇几何不可用';
    const candidate = inspectDoorCandidate(type, s.label ?? '', s.expressId, '', () => ({
      ifcType: type,
      parts: pieces.map((p) => doorPart(p.draw, p.i)),
    }));
    if (!candidate?.mesh || candidate.descriptor.status !== 'operable') return '缺少可靠门扇证据';
    try {
      this.overlays = candidate.mesh.parts.map((p, i) => {
        const leaf = candidate.descriptor.leaves.find((l) => l.parts.includes(i));
        const m = new T.Matrix4().fromArray(p.matrix);
        if (leaf)
          m.premultiply(
            toView
              .clone()
              .multiply(doorTransform(leaf.motion, leaf.motion.openAngle))
              .multiply(toWalk),
          );
        return preview(p, m);
      });
      for (const { draw, i } of pieces) {
        const r = draw.block.ranges;
        this.doorway.expandByPoint(new T.Vector3().fromArray(r, i * 10));
        this.doorway.expandByPoint(new T.Vector3().fromArray(r, i * 10 + 3));
        this.mask(draw, i, this.undo);
      }
      for (const o of this.overlays) this.scene.add(o.mesh);
      this.source = s;
      return '已开启巡视门扇 · E 关门';
    } catch {
      this.reset();
      return '门扇开启失败';
    }
  }
}
