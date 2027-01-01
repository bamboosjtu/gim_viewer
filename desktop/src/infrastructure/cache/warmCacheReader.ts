import asset from './warmCacheWorker.ts?worker&url';
import type { CacheReply, CacheRequest } from './warmCacheWorker.js';
import { createMeasuredWorker, measurementWorkerUrl } from '../../measurement/hostWorker.js';
import type { SourceGeometryOccurrenceCatalog } from '../../gim/engineering/geometryOccurrences.js';
import type { SubstationSpatialSemanticSnapshot } from './substationSpatialCodec.js';

export const useCacheWorker = (bytes: Uint8Array) =>
  typeof Worker !== 'undefined' && bytes.byteLength >= 4 * 1024 * 1024;
const tables = {
  physical: ['occurrences', 'diagnostics'],
  spatial: [
    'nodes',
    'objects',
    'links',
    'models',
    'placementGroups',
    'rootNodeKeys',
    'identityPlacementLinks',
  ],
};
export function readWarmCache(
  request: CacheRequest & { type: 'physical' },
  signal?: AbortSignal,
): Promise<SourceGeometryOccurrenceCatalog>;
export function readWarmCache(
  request: CacheRequest & { type: 'spatial' },
  signal?: AbortSignal,
): Promise<SubstationSpatialSemanticSnapshot>;
export async function readWarmCache(request: CacheRequest, signal?: AbortSignal): Promise<unknown> {
  signal?.throwIfAborted();
  const worker = createMeasuredWorker(
    'spatial',
    (id) =>
      new Worker(measurementWorkerUrl(asset, id), { type: 'module', ...(id ? { name: id } : {}) }),
  );
  const pages = new Map<string, unknown[]>();
  for (const name of tables[request.type]) pages.set(name, []);
  let rejectWork!: (error: Error) => void;
  const cancel = () => rejectWork(new DOMException('Expired cache read', 'AbortError'));
  const timeout = setTimeout(cancel, 120000);
  try {
    return await new Promise<unknown>((resolve, reject) => {
      rejectWork = reject;
      signal?.addEventListener('abort', cancel, { once: true });
      worker.onerror = () => reject(Error('缓存解码线程不可用'));
      worker.onmessageerror = () => reject(Error('读取缓存页失败'));
      worker.onmessage = ({ data }: MessageEvent<CacheReply>) => {
        if ('error' in data) {
          reject(Error(data.error));
          return;
        }
        if ('done' in data) {
          resolve({ ...data.header, ...Object.fromEntries(pages) });
          return;
        }
        const target = pages.get(data.page);
        if (!target || data.values.length > 384) {
          reject(Error('缓存分页无效'));
          return;
        }
        target.push(...data.values);
      };
      const input = request.bytes;
      const bytes =
        input.byteOffset === 0 &&
        input.byteLength === input.buffer.byteLength &&
        input.buffer instanceof ArrayBuffer
          ? input
          : input.slice();
      worker.postMessage({ ...request, bytes }, [bytes.buffer]);
    });
  } finally {
    signal?.removeEventListener('abort', cancel);
    clearTimeout(timeout);
    worker.terminate();
  }
}
