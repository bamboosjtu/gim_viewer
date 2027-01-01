import {
  RANGE,
  align4,
  sceneLayout,
  SCENE_LIMIT,
  type SceneBlock,
} from '../../../shared/stationScene.js';
export type Extent = [number, number, number, number, number, number];
export interface PageInfo {
  id: number;
  size: number;
  count: number;
  extent: Extent;
  source: 'dev' | 'ifc';
}
type Row = Pick<SceneBlock, 'sources' | 'origin' | 'kind' | 'scale' | 'vertices' | 'indices'> & {
  instanced: boolean;
  extent: Extent;
};
export interface GeometryPage {
  generation: string;
  id: number;
  rows: Row[];
  buffer: ArrayBuffer;
}
export function extentFor(r: Float32Array): Extent {
  const b: Extent = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < r.length; i += RANGE) {
    for (let j = 0; j < 3; j++) {
      b[j] = Math.min(b[j], r[i + j]);
      b[j + 3] = Math.max(b[j + 3], r[i + j + 3]);
    }
  }
  if (!validExtent(b)) throw Error('无效几何范围');
  return b;
}
export function validExtent(b: Extent) {
  return (
    Array.isArray(b) &&
    b.length === 6 &&
    b.every(Number.isFinite) &&
    b[0] <= b[3] &&
    b[1] <= b[4] &&
    b[2] <= b[5]
  );
}
const sizeOf = (b: SceneBlock) =>
  align4(sceneLayout(b.vertices, b.indices, b.scale).size) +
  b.ranges.byteLength +
  (b.matrices?.byteLength ?? 0);
export function planPages(blocks: SceneBlock[], target = 8 * 1024 * 1024) {
  const ordered = blocks.map((b) => ({
    b,
    box: b.extent ?? extentFor(b.ranges),
    source: b.sources[0].kind,
  }));
  ordered.sort((a, b) =>
    a.source === b.source
      ? a.box[0] - b.box[0] || a.box[2] - b.box[2] || a.box[1] - b.box[1]
      : a.source === 'dev'
        ? -1
        : 1,
  );
  const pages: { info: PageInfo; blocks: SceneBlock[] }[] = [];
  let current: (typeof pages)[number] | undefined;
  for (const { b, box, source } of ordered) {
    const size = sizeOf(b);
    if (!current || current.info.source !== source || current.info.size + size > target) {
      current = {
        info: { id: pages.length, source, count: 0, extent: [...box], size: 0 },
        blocks: [],
      };
      pages.push(current);
    }
    const info = current.info;
    for (let k = 0; k < 3; k++) {
      info.extent[k] = Math.min(info.extent[k], box[k]);
      info.extent[k + 3] = Math.max(info.extent[k + 3], box[k + 3]);
    }
    info.size += size;
    info.count++;
    current.blocks.push(b);
  }
  return pages;
}
export function encodePage(generation: string, info: PageInfo, blocks: SceneBlock[]): GeometryPage {
  const buffer = new ArrayBuffer(info.size),
    dest = new Uint8Array(buffer);
  let at = 0;
  function append(bytes: Uint8Array) {
    dest.set(bytes, at);
    at += align4(bytes.length);
  }
  const rows = blocks.map((b) => {
    const { vertices, indices, scale, origin, kind, sources, ranges, matrices } = b;
    append(new Uint8Array(b.data, b.offset ?? 0, sceneLayout(vertices, indices, scale).size));
    append(new Uint8Array(ranges.buffer, ranges.byteOffset, ranges.byteLength));
    if (matrices) append(new Uint8Array(matrices.buffer, matrices.byteOffset, matrices.byteLength));
    return {
      vertices,
      indices,
      scale,
      origin,
      kind,
      sources,
      extent: b.extent ?? extentFor(ranges),
      instanced: !!matrices,
    };
  });
  if (at !== info.size) throw Error('页面大小异常');
  return { id: info.id, generation, rows, buffer };
}
/** Typed arrays borrow one immutable page. Mutable selection bytes belong to this render session. */
export function decodePage(page: GeometryPage, info: PageInfo, generation: string): SceneBlock[] {
  if (
    !page ||
    page.id !== info.id ||
    page.generation !== generation ||
    page.rows?.length !== info.count ||
    !(page.buffer instanceof ArrayBuffer) ||
    page.buffer.byteLength !== info.size ||
    info.size > SCENE_LIMIT
  )
    throw Error('缓存页不匹配');
  const data = page.buffer;
  let at = 0;
  const blocks = page.rows.map(({ instanced, ...b }) => {
    if (
      !validExtent(b.extent) ||
      b.sources[0]?.kind !== info.source ||
      !Number.isSafeInteger(b.vertices) ||
      !Number.isSafeInteger(b.indices) ||
      b.vertices <= 0 ||
      b.indices <= 0
    )
      throw Error('页内目录无效');
    const offset = at,
      len = sceneLayout(b.vertices, b.indices, b.scale).size;
    at += align4(len);
    const ranges = new Float32Array(data, at, b.sources.length * RANGE);
    at += ranges.byteLength;
    const matrices = instanced ? new Float32Array(data, at, b.sources.length * 16) : undefined;
    at += matrices?.byteLength ?? 0;
    return { ...b, data, offset, ranges, matrices };
  });
  if (at !== data.byteLength) throw Error('页边界不符');
  return blocks;
}
