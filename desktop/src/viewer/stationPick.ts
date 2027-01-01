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
export class StationPick {
  plane?: T.Plane;
  hidden?: string;
  private undo: (() => void)[] = [];
  constructor(private draws: DrawBlock[]) {}
  pick(camera: T.PerspectiveCamera, x: number, y: number, part: boolean) {
    const hit = this.cast(camera, x, y)?.source;
    this.highlight(hit ? (s) => sameSource(s, hit, part) : () => false);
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
  highlight(match: (source: SceneSource) => boolean) {
    const bounds = new T.Box3(),
      box = new T.Box3();
    for (const undo of this.undo) undo();
    this.undo = [];
    for (const d of this.draws) {
      for (const [i, source] of d.block.sources.entries()) {
        if (!match(source)) continue;
        box.min.fromArray(d.block.ranges, i * RANGE);
        box.max.fromArray(d.block.ranges, i * RANGE + 3);
        bounds.union(box);
        paint(d, i, this.undo);
      }
    }
    return bounds;
  }
  private nearest(ray: T.Raycaster) {
    const probe = new T.Mesh();
    const box = new T.Box3(),
      hits: T.Intersection[] = [];
    let nearest: { source: SceneSource; point: T.Vector3 } | undefined;
    for (const { object, block } of this.draws) {
      const { ranges, sources } = block,
        g = object.geometry;
      const pad = block.kind === 'line' ? 0.081 : 0.001;
      try {
        for (let i = 0; i < sources.length; i++) {
          const source = sources[i];
          if (
            source.kind === 'dev' &&
            this.hidden === source.placement.root &&
            !object.userData.detail
          )
            continue;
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
  const coords: number[][] = [[], [], []];
  for (const { ranges } of model.blocks) {
    for (let i = 0; i < ranges.length; i += RANGE) {
      for (let k = 0; k < 3; k++) coords[k].push(ranges[i + k], ranges[i + k + 3]);
    }
  }
  if (coords[0].length < 2000) return box;
  for (const [axis, values] of coords.entries()) {
    values.sort((a, b) => a - b);
    const trim = Math.floor(values.length * 0.002),
      low = values[trim],
      high = values[values.length - 1 - trim];
    const span = high - low;
    if (span < 1) continue;
    box.min.setComponent(axis, Math.max(box.min.getComponent(axis), low - span * 0.065));
    box.max.setComponent(axis, Math.min(box.max.getComponent(axis), high + span * 0.065));
  }
  return box;
}
