import * as T from 'three';
import { RANGE, type SceneBlock, type SceneSource } from '../shared/stationScene.js';

export type DrawBlock = { object: T.Mesh | T.LineSegments; block: SceneBlock };
export function sameSource(a: SceneSource, b: SceneSource, part: boolean) {
  if (a.kind === 'ifc')
    return b.kind === 'ifc' && a.expressId === b.expressId && a.modelId === b.modelId;
  return (
    b.kind === 'dev' &&
    a.placement.root === b.placement.root &&
    (!part || (a.assemblyPath === b.assemblyPath && a.devPath === b.devPath))
  );
}
function paint({ object, block }: DrawBlock, i: number, undo: (() => void)[]) {
  if (object instanceof T.InstancedMesh) {
    const previous = new T.Color();
    object.getColorAt(i, previous);
    const update = (c: T.Color) => {
      object.setColorAt(i, c);
      object.instanceColor!.needsUpdate = true;
    };
    undo.push(() => update(previous));
    update(new T.Color(0x00c8ff));
    return;
  }
  const color = object.geometry.getAttribute('color') as T.BufferAttribute;
  const start = block.ranges[i * RANGE + 8] * 4,
    end = start + block.ranges[i * RANGE + 9] * 4;
  if (start < 0 || end > color.array.length || start >= end) return;
  const previous = color.array.slice(start, end);
  const update = () => {
    color.addUpdateRange(start, end - start);
    color.needsUpdate = true;
  };
  undo.push(() => {
    color.array.set(previous, start);
    update();
  });
  for (let k = start; k < end; k += 4) {
    color.array[k] = 0;
    color.array[k + 1] = 145;
    color.array[k + 2] = 255;
    color.array[k + 3] = 255;
  }
  update();
}
type Piece = { draw: DrawBlock; i: number };
function ownerKey(source: SceneSource) {
  return source.kind === 'dev'
    ? source.placement.root
    : JSON.stringify([source.modelId, source.expressId]);
}
export class StationPick {
  private owners?: Map<string, Piece[]>;
  changed() {
    this.owners = undefined;
  }
  private pieces() {
    if (!this.owners) {
      const owners = new Map<string, Piece[]>();
      for (const draw of this.draws) {
        for (const [i, s] of draw.block.sources.entries()) {
          const k = ownerKey(s);
          let list = owners.get(k);
          if (!list) owners.set(k, (list = []));
          list.push({ draw, i });
        }
      }
      this.owners = owners;
    }
    return this.owners;
  }
  highlightSources(targets: SceneSource[], match: (source: SceneSource) => boolean) {
    this.clear();
    const bounds = new T.Box3(),
      box = new T.Box3();
    if (!targets.length) return bounds;
    const owners = this.pieces();
    for (const key of new Set(targets.map(ownerKey))) {
      for (const { draw, i } of owners.get(key) ?? []) {
        const s = draw.block.sources[i];
        if (!match(s) || this.masked(s, draw.object)) continue;
        box.min.fromArray(draw.block.ranges, i * RANGE);
        box.max.fromArray(draw.block.ranges, i * RANGE + 3);
        bounds.union(box);
        paint(draw, i, this.undo);
      }
    }
    return bounds;
  }
  forSource(s: SceneSource) {
    return this.pieces().get(ownerKey(s)) ?? [];
  }
  masked(s: SceneSource, o: T.Object3D) {
    return s.kind === 'dev' && this.hidden === s.placement.root && !o.userData.detail;
  }
  clear() {
    for (const undo of this.undo) undo();
    this.undo = [];
  }

  plane?: T.Plane;
  hidden?: string;
  private undo: (() => void)[] = [];
  constructor(private draws: DrawBlock[]) {}
  pick(camera: T.PerspectiveCamera, x: number, y: number, part: boolean) {
    const hit = this.cast(camera, x, y)?.source;
    if (hit) this.highlightSources([hit], (s) => sameSource(s, hit, part));
    else this.clear();
    return hit;
  }
  cast(camera: T.PerspectiveCamera, x: number, y: number) {
    const ray = new T.Raycaster();
    ray.setFromCamera(new T.Vector2(x, y), camera);
    ray.params.Line.threshold = 0.08;
    ray.near = camera.near;
    ray.far = camera.far;
    return this.nearest(ray);
  }
  private nearest(ray: T.Raycaster) {
    const probe = new T.Mesh();
    const box = new T.Box3(),
      hits: T.Intersection[] = [];
    let nearest: { source: SceneSource; point: T.Vector3 } | undefined;
    for (const { object, block } of this.draws) {
      if (block.extent) {
        box.min.fromArray(block.extent);
        box.max.fromArray(block.extent, 3);
        if (!ray.ray.intersectsBox(box.expandByScalar(0.081))) continue;
      }
      const { ranges, sources } = block,
        g = object.geometry;
      const pad = block.kind === 'line' ? 0.081 : 0.001;
      try {
        for (let i = 0; i < sources.length; i++) {
          const source = sources[i];
          if (this.masked(source, object)) continue;
          const at = i * RANGE;
          box.min.fromArray(ranges, at);
          box.max.fromArray(ranges, at + 3);
          if (!ray.ray.intersectsBox(box.expandByScalar(pad))) continue;
          const start = ranges[at + 6],
            count = ranges[at + 7];
          if (!(start >= 0 && count > 0 && start + count <= block.indices)) continue;
          hits.length = 0;
          g.setDrawRange(start, count);
          if (object instanceof T.InstancedMesh) {
            probe.geometry = g;
            probe.material = object.material as T.Material;
            object.getMatrixAt(i, probe.matrixWorld);
            probe.raycast(ray, hits);
          } else object.raycast(ray, hits);
          for (const hit of hits)
            if (
              hit.distance < ray.far &&
              (!this.plane || this.plane.distanceToPoint(hit.point) >= 0)
            ) {
              ray.far = hit.distance;
              nearest = { source, point: hit.point };
            }
        }
      } finally {
        g.setDrawRange(0, block.indices);
      }
    }
    return nearest;
  }
}

/** Limit distant lead-ins' influence on initial framing only. Keep all draws. */
export function stationFocus(model: { blocks: SceneBlock[]; min: number[]; max: number[] }) {
  const box = new T.Box3(new T.Vector3(...model.min), new T.Vector3(...model.max));
  let count = 0;
  for (const b of model.blocks) count += 2 * b.sources.length;
  if (count < 2000) return box;
  const sorted = new Float32Array(count);
  for (let axis = 0; axis < 3; axis++) {
    let at = 0;
    for (const { ranges } of model.blocks)
      for (let i = axis; i < ranges.length; i += RANGE) {
        sorted[at++] = ranges[i];
        sorted[at++] = ranges[i + 3];
      }
    sorted.sort();
    const trim = Math.floor(count * 0.002),
      low = sorted[trim],
      high = sorted[count - 1 - trim];
    const span = high - low;
    if (span < 1) continue;
    box.min.setComponent(axis, Math.max(box.min.getComponent(axis), low - span * 0.065));
    box.max.setComponent(axis, Math.min(box.max.getComponent(axis), high + span * 0.065));
  }
  return box;
}
