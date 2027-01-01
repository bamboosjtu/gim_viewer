import type { Group, Mesh, Line, MeshStandardMaterial, BufferAttribute, Object3D } from 'three';
/** Template-local, Y-up conversion belongs to the placement owner. No display state or entity IDs. */
export interface DeviceSlice {
  positions: Float32Array;
  normals?: Float32Array;
  indices?: Uint32Array | Uint16Array | Uint8Array;
  template: string;
  matrix: number[];
  color: number[];
  line?: 'strip' | 'pairs' | 'loop';
  devPath?: string;
  assemblyPath?: string;
  referencePath?: string;
}
function address(node: Object3D, root: Group) {
  const out: Pick<DeviceSlice, 'devPath' | 'assemblyPath' | 'referencePath'> = {};
  for (let p: Object3D | null = node; p; p = p.parent) {
    for (const k of ['assemblyPath', 'referencePath', 'devPath'] as const)
      if (out[k] === undefined && typeof p.userData[k] === 'string') out[k] = p.userData[k];
    if (p === root) break;
  }
  return out;
}
function readSlice(o: Object3D, root: Group, template: string): DeviceSlice {
  const mesh = o as Mesh,
    g = mesh.geometry,
    mat = mesh.material as MeshStandardMaterial;
  const a = g.attributes.position as BufferAttribute,
    n = g.attributes.normal as BufferAttribute | undefined;
  if (
    !a ||
    !mat.color ||
    mat.map ||
    mat.vertexColors ||
    'isInstancedMesh' in o ||
    'data' in a ||
    a.itemSize !== 3 ||
    !(a.array instanceof Float32Array) ||
    (n && ('data' in n || n.itemSize !== 3 || !(n.array instanceof Float32Array)))
  )
    throw Error('设备属性不支持直接输出');
  const indices = g.index?.array;
  if (
    indices &&
    !(
      indices instanceof Uint32Array ||
      indices instanceof Uint16Array ||
      indices instanceof Uint8Array
    )
  )
    throw Error('不支持的索引格式');
  return {
    ...address(o, root),
    template,
    positions: a.array,
    normals: n?.array as Float32Array | undefined,
    indices,
    matrix: o.matrixWorld.toArray(),
    color: [mat.color.r, mat.color.g, mat.color.b, mat.opacity],
    line: (o as Line).isLine
      ? o.type === 'LineSegments'
        ? 'pairs'
        : o.type === 'LineLoop'
          ? 'loop'
          : 'strip'
      : undefined,
  };
}
export function deviceSlices(group: Group, path: string) {
  if (group.parent) throw Error('需要独立的设备模板');
  group.updateWorldMatrix(false, true);
  const parts: DeviceSlice[] = [],
    ids = new Map<object, number>();
  group.traverse((o) => {
    if (!(o as Mesh).isMesh && !(o as Line).isLine) return;
    const geometry = (o as Mesh).geometry;
    if (!ids.has(geometry)) ids.set(geometry, ids.size);
    // Only a geometry resource slot, never a part or occurrence address.
    parts.push(readSlice(o, group, JSON.stringify([path, ids.get(geometry)])));
  });
  return parts;
}
export function ownedDeviceBatch(group: Group, path: string, limit: number) {
  const parts = deviceSlices(group, path);
  let size = 0;
  const spans = new Map<ArrayBufferView, number>();
  for (const p of parts)
    for (const v of [p.positions, p.normals, p.indices]) {
      if (!v || spans.has(v)) continue;
      spans.set(v, size);
      size += Math.ceil(v.byteLength / 4) * 4;
    }
  if (!size || size > limit) throw Error('设备批次超出传输预算');
  const bytes = new Uint8Array(size);
  for (const [a, at] of spans) bytes.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), at);
  const view = <T extends Float32Array | Uint32Array | Uint16Array | Uint8Array>(a: T): T => {
    const C = a.constructor as new (buffer: ArrayBuffer, at: number, count: number) => T;
    return new C(bytes.buffer, spans.get(a)!, a.length);
  };
  for (const p of parts) {
    p.positions = view(p.positions);
    if (p.normals) p.normals = view(p.normals);
    if (p.indices) p.indices = view(p.indices);
  }
  return { bytes, parts };
}
