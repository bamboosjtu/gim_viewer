/** v1 static DEV recipe. Preserve the hierarchy and extras used by assembly picking.
 * A template owns one contiguous allocation, shared across its occurrences. */
import * as T from 'three';
import { createSourcePlacementMatrix, type DevGlbTemplate } from './devGlbTemplateRuntime.js';
import type { TemplateRow, Occurrence } from './devLodTypes.js';
import { isUsableAffineMatrix } from '@gim/gim-sdk/geometry';

type Placement = Pick<Occurrence['entry'], 'rootOccurrence' | 'instanceKey' | 'placementMatrix'>;
type ArrayKind =
  'Float32Array' | 'Uint32Array' | 'Uint16Array' | 'Uint8Array' | 'Int16Array' | 'Int8Array';
const arrays = { Float32Array, Uint32Array, Uint16Array, Uint8Array, Int16Array, Int8Array };
type Attribute = [ArrayKind, number, number, number, boolean];
type Geometry = {
  attributes: [string, Attribute][];
  index?: Attribute;
  bounds?: number[];
  groups: T.BufferGeometry['groups'];
  name: string;
  extras: T.BufferGeometry['userData'];
};
type Material = {
  line: boolean;
  name: string;
  color: number[];
  opacity: number;
  transparent: boolean;
  side: T.Side;
  vertexColors: boolean;
  depthWrite: boolean;
  depthTest: boolean;
  alphaTest: number;
  roughness?: number;
  metalness?: number;
  emissive?: number[];
  extras: T.Material['userData'];
};
type Node = {
  parent: number;
  type: string;
  name: string;
  extras: T.Object3D['userData'];
  matrix: number[];
  visible: boolean;
  layers: number;
  geometry?: number;
  material?: number | number[];
};
type Recipe = {
  key: string;
  sha: string;
  status: TemplateRow['status'];
  diagnostics: TemplateRow['diagnostics'];
  geometry: Geometry[];
  materials: Material[];
  nodes: Node[];
  placements: [string, string, number[]][];
};
export interface EncodedTemplate {
  header: Uint8Array;
  chunks: Uint8Array[];
  size: number;
}
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
function check(ok: unknown): asserts ok {
  if (!ok) throw Error('Invalid or unsupported DEV scene');
}
function materialRow(m: T.Material): Material {
  check(m.type === 'MeshStandardMaterial' || m.type === 'LineBasicMaterial');
  const a = m as T.MeshStandardMaterial;
  return {
    line: m.type === 'LineBasicMaterial',
    name: m.name,
    color: a.color.toArray(),
    opacity: m.opacity,
    transparent: m.transparent,
    side: m.side,
    vertexColors: m.vertexColors,
    depthWrite: m.depthWrite,
    depthTest: m.depthTest,
    alphaTest: m.alphaTest,
    roughness: a.roughness,
    metalness: a.metalness,
    emissive: a.emissive?.toArray(),
    extras: m.userData,
  };
}
function materialFrom(row: Material) {
  const { line, color, emissive, extras, ...props } = row;
  const m = line ? new T.LineBasicMaterial(props) : new T.MeshStandardMaterial(props);
  m.color.fromArray(color);
  if (m instanceof T.MeshStandardMaterial && emissive) m.emissive.fromArray(emissive);
  m.userData = extras;
  return m;
}
function geometryEncoder() {
  const chunks: Uint8Array[] = [];
  let size = 0;
  function write(a: T.BufferAttribute | T.InterleavedBufferAttribute): Attribute {
    check(
      a instanceof T.BufferAttribute &&
        Object.prototype.hasOwnProperty.call(arrays, a.array.constructor.name),
    );
    const v = a.array;
    const offset = size;
    chunks.push(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
    size += Math.ceil(v.byteLength / 4) * 4;
    return [v.constructor.name as ArrayKind, offset, v.length, a.itemSize, a.normalized];
  }
  function serialize(g: T.BufferGeometry): Geometry {
    check(!g.drawRange.start && g.drawRange.count === Infinity);
    const b = g.boundingBox;
    return {
      name: g.name,
      extras: g.userData,
      attributes: Object.entries(g.attributes).map(([k, a]) => [k, write(a)]),
      index: g.index ? write(g.index) : undefined,
      groups: g.groups,
      bounds: b ? [...b.min.toArray(), ...b.max.toArray()] : undefined,
    };
  }
  return { chunks, serialize, size: () => size };
}
function geometryFrom(row: Geometry, data: Uint8Array<ArrayBuffer>) {
  const g = new T.BufferGeometry();
  function attribute([kind, offset, len, width, normalized]: Attribute) {
    check(
      Object.prototype.hasOwnProperty.call(arrays, kind) &&
        Number.isSafeInteger(offset) &&
        offset >= 0 &&
        Number.isSafeInteger(len) &&
        len > 0 &&
        Number.isSafeInteger(width) &&
        width > 0 &&
        width <= 4 &&
        len % width === 0,
    );
    const ctor = arrays[kind];
    check(offset + len * ctor.BYTES_PER_ELEMENT <= data.length);
    return new T.BufferAttribute(
      new ctor(data.buffer, data.byteOffset + offset, len),
      width,
      normalized,
    );
  }
  for (const [key, spec] of row.attributes) {
    check(['position', 'normal', 'uv', 'uv1', 'color', 'tangent'].includes(key));
    g.setAttribute(key, attribute(spec));
  }
  check(g.attributes.position?.itemSize === 3);
  if (row.index) {
    check(
      ['Uint32Array', 'Uint16Array', 'Uint8Array'].includes(row.index[0]) && row.index[3] === 1,
    );
    g.setIndex(attribute(row.index));
  }
  if (row.bounds) {
    check(row.bounds.length === 6 && row.bounds.every(Number.isFinite));
    g.boundingBox = new T.Box3(
      new T.Vector3().fromArray(row.bounds),
      new T.Vector3().fromArray(row.bounds, 3),
    );
  }
  g.groups = row.groups;
  g.name = row.name;
  g.userData = row.extras;
  return g;
}
function graph(t: DevGlbTemplate, geo: T.BufferGeometry[], mats: T.Material[]) {
  const nodes: Node[] = [],
    ids = new Map<T.Object3D, number>();
  const geometries = new Map(geo.map((g, i) => [g, i])),
    materials = new Map(mats.map((m, i) => [m, i]));
  t.scene.traverse((o) => {
    check(
      ['Group', 'Object3D', 'Mesh', 'Line', 'LineSegments', 'LineLoop'].includes(o.type) &&
        !o.renderOrder &&
        !o.castShadow &&
        !o.receiveShadow,
    );
    const mesh = o as T.Mesh;
    const node: Node = {
      parent: o === t.scene ? -1 : ids.get(o.parent!)!,
      name: o.name,
      extras: o.userData,
      type: o.type,
      matrix: o.matrix.toArray(),
      visible: o.visible,
      layers: o.layers.mask,
    };
    if (mesh.geometry) {
      node.geometry = geometries.get(mesh.geometry);
      node.material = Array.isArray(mesh.material)
        ? mesh.material.map((m) => materials.get(m)!)
        : materials.get(mesh.material);
    }
    ids.set(o, nodes.length);
    nodes.push(node);
  });
  return nodes;
}
export function encodeSceneTemplate(
  key: string,
  row: TemplateRow,
  entries: Placement[],
): EncodedTemplate {
  const t = row.template;
  check(!t.textureRefs.size && entries.length > 0 && entries.length <= 50000);
  const geo = [...t.geometryRefs],
    mats = [...t.materialRefs],
    pool = geometryEncoder();
  const recipe: Recipe = {
    key,
    sha: row.sha,
    status: row.status,
    diagnostics: row.diagnostics,
    geometry: geo.map(pool.serialize),
    materials: mats.map(materialRow),
    nodes: graph(t, geo, mats),
    placements: entries.map((e) => [
      e.rootOccurrence,
      e.instanceKey,
      createSourcePlacementMatrix(e.placementMatrix).toArray(),
    ]),
  };
  const header = encoder.encode(JSON.stringify(recipe));
  check(header.length <= 4 * 1024 * 1024);
  return { header, chunks: pool.chunks, size: 8 + Math.ceil(header.length / 4) * 4 + pool.size() };
}
export function packScene(rows: EncodedTemplate[]) {
  const buf = new Uint8Array(rows.reduce((n, r) => n + r.size, 0)),
    view = new DataView(buf.buffer);
  let pos = 0;
  for (const r of rows) {
    view.setUint32(pos, r.size, true);
    view.setUint32(pos + 4, r.header.length, true);
    buf.set(r.header, pos + 8);
    pos += 8 + Math.ceil(r.header.length / 4) * 4;
    for (const chunk of r.chunks) {
      buf.set(chunk, pos);
      pos += Math.ceil(chunk.length / 4) * 4;
    }
  }
  return buf;
}
export function sceneDirectory(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const records = new Map<string, { recipe: Recipe; data: Uint8Array }>();
  for (let pos = 0; pos < bytes.length;) {
    const size = view.getUint32(pos, true),
      len = view.getUint32(pos + 4, true),
      start = pos + 8 + Math.ceil(len / 4) * 4;
    check(len > 0 && len <= 4 * 1024 * 1024 && start <= pos + size && pos + size <= bytes.length);
    const recipe = JSON.parse(decoder.decode(bytes.subarray(pos + 8, pos + 8 + len))) as Recipe;
    check(typeof recipe.key === 'string' && !records.has(recipe.key));
    records.set(recipe.key, { recipe, data: bytes.subarray(start, pos + size) });
    pos += size;
  }
  return records;
}
function instantiate(nodes: Node[], geo: T.BufferGeometry[], mats: T.Material[]): T.Group {
  const tree: T.Object3D[] = [];
  for (const row of nodes) {
    const g = row.geometry == null ? null : geo[row.geometry];
    const m = Array.isArray(row.material)
      ? row.material.map((i) => mats[i])
      : row.material == null
        ? undefined
        : mats[row.material];
    let obj: T.Object3D;
    if (g && m) {
      check(!Array.isArray(m) || m.every(Boolean));
      if (row.type === 'Mesh') obj = new T.Mesh(g, m);
      else if (row.type === 'Line') obj = new T.Line(g, m);
      else if (row.type === 'LineSegments') obj = new T.LineSegments(g, m);
      else if (row.type === 'LineLoop') obj = new T.LineLoop(g, m);
      else throw Error('Unsupported scene primitive');
    } else {
      check(row.type === 'Group' || row.type === 'Object3D');
      obj = row.type === 'Group' ? new T.Group() : new T.Object3D();
    }
    obj.matrixAutoUpdate = false;
    obj.matrix.fromArray(row.matrix);
    obj.matrix.decompose(obj.position, obj.quaternion, obj.scale);
    obj.name = row.name;
    obj.userData = { ...row.extras };
    obj.visible = row.visible;
    obj.layers.mask = row.layers;
    if (tree.length) tree[row.parent].add(obj);
    tree.push(obj);
  }
  const root = tree[0];
  check(root instanceof T.Group);
  return root as T.Group;
}
export function restoreSceneTemplate(
  record: { recipe: Recipe; data: Uint8Array },
  expected: Placement[],
) {
  const { recipe: r } = record;
  check(
    r.placements.length === expected.length && r.placements.length > 0 && r.nodes.length <= 50000,
  );
  check(
    r.diagnostics.status === r.status &&
      ['complete', 'partial'].includes(r.status) &&
      /^[0-9a-f]{64}$/i.test(r.sha),
  );
  const source = new Map(expected.map((e) => [e.rootOccurrence, e]));
  const matrices = new Map<string, T.Matrix4>();
  for (const [id, instance, values] of r.placements) {
    const item = source.get(id);
    check(item?.instanceKey === instance && !matrices.has(id) && isUsableAffineMatrix(values));
    const placement = new T.Matrix4().fromArray(values);
    check(placement.equals(createSourcePlacementMatrix(item.placementMatrix)));
    matrices.set(id, placement);
  }
  const depth: number[] = [];
  for (const n of r.nodes) {
    const level = depth.length ? depth[n.parent] + 1 : 0;
    check(level <= 128 && isUsableAffineMatrix(n.matrix));
    depth.push(level);
  }
  // Avoid pinning a complete shard when an individual template survives LRU eviction.
  const data = record.data.slice(),
    geo = r.geometry.map((g) => geometryFrom(g, data)),
    mats = r.materials.map(materialFrom);
  const create = () => instantiate(r.nodes, geo, mats);
  return {
    scene: create(),
    create,
    matrices,
    sha: r.sha,
    status: r.status,
    diagnostics: r.diagnostics,
    bytes: data.length,
  };
}
