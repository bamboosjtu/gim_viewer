import { Box3, Vector3, Matrix3, Matrix4 } from 'three';
import {
  SCENE_LIMIT,
  sceneLayout,
  RANGE,
  type ScenePart,
  type SceneBlock,
  type SceneKey,
  type StationScene,
} from '../shared/stationScene.js';

type Section = { part: ScenePart; start: number; end: number; n: number };
type Tile = { kind: SceneBlock['kind']; sections: Section[]; vertices: number; indices: number };
function bounds() {
  return { lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity] };
}
function include(b: ReturnType<typeof bounds>, x: number, y: number, z: number) {
  b.lo[0] = Math.min(b.lo[0], x);
  b.lo[1] = Math.min(b.lo[1], y);
  b.lo[2] = Math.min(b.lo[2], z);
  b.hi[0] = Math.max(b.hi[0], x);
  b.hi[1] = Math.max(b.hi[1], y);
  b.hi[2] = Math.max(b.hi[2], z);
}
function positions(section: Section, p: Float32Array, b: ReturnType<typeof bounds>) {
  const { part, start, n } = section,
    m = part.matrix,
    v = part.positions;
  for (let i = 0; i < n; i++) {
    const j = i * (part.interleaved ? 6 : 3),
      x = v[j],
      y = v[j + 1],
      z = v[j + 2],
      k = (i + start) * 3;
    p[k] = m[0] * x + m[4] * y + m[8] * z + m[12];
    p[k + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
    p[k + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
    include(b, p[k], p[k + 1], p[k + 2]);
  }
}
function writeVertices(section: Section, colors: Uint8Array, normals: Int8Array) {
  const { part, start, n } = section;
  const color = part.color.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255));
  const normal = new Matrix3().getNormalMatrix(new Matrix4().fromArray(part.matrix)).elements;
  const v = part.interleaved ? part.positions : part.normals;
  for (let i = 0; i < n; i++) {
    const k = (i + start) * 4;
    colors[k] = color[0];
    colors[k + 1] = color[1];
    colors[k + 2] = color[2];
    colors[k + 3] = color[3];
    if (!v) continue;
    const j = part.interleaved ? 6 * i + 3 : 3 * i,
      x = v[j],
      y = v[j + 1],
      z = v[j + 2];
    const a = normal[0] * x + normal[3] * y + normal[6] * z,
      b = normal[1] * x + normal[4] * y + normal[7] * z,
      c = normal[2] * x + normal[5] * y + normal[8] * z;
    const f = 127 / (Math.sqrt(a * a + b * b + c * c) || 1),
      l = (i + start) * 3;
    normals[l] = Math.round(a * f);
    normals[l + 1] = Math.round(b * f);
    normals[l + 2] = Math.round(c * f);
  }
}
function writeIndices({ part, start, end, n }: Section, out: Uint16Array | Uint32Array) {
  const ids = part.indices,
    size = ids?.length ?? n;
  const get = (i: number) => {
    const local = ids ? ids[i] : i;
    if (!(local >= 0 && local < n)) throw Error('无效几何索引');
    return start + local;
  };
  let k = end;
  if (part.line === 'strip' || part.line === 'loop') {
    for (let i = 1; i < size; i++) {
      out[k++] = get(i - 1);
      out[k++] = get(i);
    }
    if (part.line === 'loop') {
      out[k++] = get(size - 1);
      out[k++] = get(0);
    }
  } else if (!part.line && new Matrix4().fromArray(part.matrix).determinant() < 0) {
    for (let i = 0; i < size; i += 3) {
      out[k++] = get(i);
      out[k++] = get(i + 2);
      out[k++] = get(i + 1);
    }
  } else for (let i = 0; i < size; i++) out[k++] = get(i);
}
function pack(tile: Tile) {
  const { vertices, indices, kind } = tile,
    b = bounds(),
    p = new Float32Array(vertices * 3);
  const ranges = new Float32Array(tile.sections.length * RANGE);
  for (const [i, s] of tile.sections.entries()) {
    const part = bounds();
    positions(s, p, part);
    const count = (tile.sections[i + 1]?.end ?? indices) - s.end;
    ranges.set([...part.lo, ...part.hi, s.end, count, s.start, s.n], i * RANGE);
    include(b, part.lo[0], part.lo[1], part.lo[2]);
    include(b, part.hi[0], part.hi[1], part.hi[2]);
  }
  // Use a uniform tile transform so the GPU normal matrix preserves directions.
  // For spans over 64 m keep Float32 rather than coarsening small details.
  const extent = Math.max(...b.hi.map((h, k) => h - b.lo[k]));
  if (!Number.isFinite(extent)) throw Error('无效场景范围');
  const scale = extent > 0 && extent <= 64 ? extent : 0;
  const layout = sceneLayout(vertices, indices, scale),
    data = new ArrayBuffer(layout.size);
  if (scale) {
    const dest = new Uint16Array(data, 0, p.length);
    for (let i = 0; i < p.length; i++) dest[i] = Math.round(((p[i] - b.lo[i % 3]) * 65535) / scale);
  } else new Float32Array(data, 0, p.length).set(p);
  const normals = new Int8Array(data, layout.normal, vertices * 3),
    colors = new Uint8Array(data, layout.color, vertices * 4);
  const index =
    vertices > 65535
      ? new Uint32Array(data, layout.index, indices)
      : new Uint16Array(data, layout.index, indices);
  for (const s of tile.sections) {
    writeVertices(s, colors, normals);
    writeIndices(s, index);
  }
  return {
    block: {
      ranges,
      sources: tile.sections.map((s) => s.part.source),
      kind,
      vertices,
      indices,
      scale,
      data,
      origin: scale ? b.lo : [0, 0, 0],
    },
    b,
  };
}
function kindFor(part: ScenePart) {
  return part.line ? 'line' : part.color[3] < 1 ? 'glass' : 'surface';
}
type InstanceGroup = {
  prototype: ScenePart;
  placements: { source: ScenePart['source']; matrix: number[] }[];
};
function instanceBlock(group: InstanceGroup) {
  const { prototype, placements } = group;
  const part = { ...prototype, matrix: new Matrix4().toArray() };
  const n = part.positions.length / (part.interleaved ? 6 : 3),
    indices = part.indices?.length ?? n;
  const { block, b } = pack({
    vertices: n,
    indices,
    kind: 'surface',
    sections: [{ part, start: 0, end: 0, n }],
  });
  const local = new Box3(new Vector3(...b.lo), new Vector3(...b.hi));
  const ranges = new Float32Array(placements.length * RANGE),
    matrices = new Float32Array(placements.length * 16);
  const transform = new Matrix4()
    .makeScale(...new Vector3().setScalar(block.scale || 1).toArray())
    .setPosition(new Vector3(...block.origin));
  const world = new Box3();
  for (const [i, p] of placements.entries()) {
    const matrix = new Matrix4().fromArray(p.matrix);
    const box = local.clone().applyMatrix4(matrix);
    world.union(box);
    ranges.set([...box.min.toArray(), ...box.max.toArray(), 0, indices, 0, n], i * RANGE);
    matrix.multiply(transform).toArray(matrices, i * 16);
  }
  return {
    block: {
      ...block,
      origin: [0, 0, 0],
      scale: block.scale,
      ranges,
      matrices,
      sources: placements.map((p) => p.source),
    },
    b: { lo: world.min.toArray(), hi: world.max.toArray() },
  };
}
export class StationPack {
  private seen = new Set<string>();
  private repeats = new Map<string, InstanceGroup>();
  private repeated(part: ScenePart, n: number) {
    if (
      !part.template ||
      part.line ||
      part.color[3] < 1 ||
      n < 96 ||
      new Matrix4().fromArray(part.matrix).determinant() <= 0
    )
      return false;
    const id = part.template + '|' + part.color.join('/');
    // DEV batches already know which templates have multiple placements. Store
    // their first copy in the same prototype instead of baking a second mesh.
    if (!part.sharedPlacement && !this.seen.has(id)) {
      this.seen.add(id);
      return false;
    }
    let group = this.repeats.get(id);
    if (!group) {
      group = { prototype: part, placements: [] };
      this.repeats.set(id, group);
      this.pending +=
        part.positions.byteLength +
        (part.indices?.byteLength ?? 0) +
        (part.normals?.byteLength ?? 0);
    }
    group.placements.push({ matrix: part.matrix, source: part.source });
    if (this.pending > 128 * 1024 * 1024 || group.placements.length >= 4096) this.flushInstances();
    return true;
  }
  private flushInstances() {
    for (const group of this.repeats.values()) {
      const p = group.prototype;
      this.pending -=
        p.positions.byteLength + (p.indices?.byteLength ?? 0) + (p.normals?.byteLength ?? 0);
      this.commit(instanceBlock(group));
    }
    this.repeats.clear();
  }
  private blocks: SceneBlock[] = [];
  private tiles = new Map<string, Tile>();
  private box = bounds();
  private bytes = 0;
  private pending = 0;

  openRelations = 0;
  deferredOpenings = 0;
  unknownOpenings = 0;
  devRoots = 0;
  ifcFiles = 0;
  readonly nonMeshIfc = new Map<string, 'spatial-only' | 'plan-annotations'>();
  private flush(key: string, tile: Tile) {
    this.tiles.delete(key);
    this.pending -= tile.vertices * 28 + tile.indices * 4;
    this.commit(pack(tile));
  }
  private commit({ block, b }: { block: SceneBlock; b: ReturnType<typeof bounds> }) {
    this.bytes +=
      block.data.byteLength + block.ranges.byteLength + (block.matrices?.byteLength ?? 0);
    if (this.bytes > SCENE_LIMIT || this.blocks.length >= 8192) throw Error('超出快开缓存容量');
    block.extent = [b.lo[0], b.lo[1], b.lo[2], b.hi[0], b.hi[1], b.hi[2]];
    this.blocks.push(block);
    include(this.box, b.lo[0], b.lo[1], b.lo[2]);
    include(this.box, b.hi[0], b.hi[1], b.hi[2]);
  }
  add(part: ScenePart) {
    const m = part.matrix,
      n = part.positions.length / (part.interleaved ? 6 : 3),
      count = part.indices?.length ?? n;
    if (!n || !count) return;
    validatePart(part, n, count);
    if (this.repeated(part, n)) return;
    const kind = kindFor(part);
    const key =
      part.source.kind + '/' + kind + '/' + Math.floor(m[12] / 48) + '/' + Math.floor(m[14] / 48);
    const indices =
      part.line === 'strip' ? 2 * (count - 1) : part.line === 'loop' ? 2 * count : count;
    if (!indices) return;
    if (indices % (part.line ? 2 : 3)) throw Error('无效图元数量');
    let tile = this.tiles.get(key);
    if (tile && (tile.vertices + n > 65535 || tile.indices + indices > 524288)) {
      this.flush(key, tile);
      tile = undefined;
    }
    if (!tile) {
      tile = { kind, vertices: 0, indices: 0, sections: [] };
      this.tiles.set(key, tile);
    }
    tile.sections.push({ part, start: tile.vertices, n, end: tile.indices });
    tile.vertices += n;
    tile.indices += indices;
    this.pending += n * 28 + indices * 4;
    if (tile.vertices > 65535) this.flush(key, tile);
    if (this.pending > 96 * 1024 * 1024) this.drain();
  }
  private drain() {
    this.flushInstances();
    for (const [id, tile] of this.tiles) {
      if (this.pending <= 64 * 1024 * 1024) break;
      this.flush(id, tile);
    }
  }
  finish(key: SceneKey): StationScene {
    this.flushInstances();
    for (const [id, tile] of this.tiles) this.flush(id, tile);
    let triangles = 0,
      lines = 0;
    for (const b of this.blocks)
      if (b.kind === 'line') lines += b.indices / 2;
      else triangles += (b.indices / 3) * (b.matrices ? b.sources.length : 1);
    return {
      ...key,
      version: 1,
      blocks: this.blocks,
      triangles,
      lines,
      min: this.box.lo,
      max: this.box.hi,
      bytes: this.bytes,
      devRoots: this.devRoots,
      ifcFiles: this.ifcFiles,
    };
  }
}

function validatePart(part: ScenePart, n: number, count: number) {
  const m = part.matrix;
  if (
    part.color.length !== 4 ||
    !part.color.every(Number.isFinite) ||
    (part.normals && part.normals.length !== n * 3)
  )
    throw Error('无效颜色或法向量');
  if (
    m.length !== 16 ||
    !m.every(Number.isFinite) ||
    !Number.isInteger(n) ||
    n > 4000000 ||
    count > 12000000
  )
    throw Error('无效模型数据');
}
