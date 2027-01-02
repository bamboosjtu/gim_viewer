import { readWindows } from '../../runtime/geometry/stationQueue.js';
import {
  SCENE_LIMIT,
  validScene,
  type SceneKey,
  type StationScene,
} from '../../shared/stationScene.js';
const store = 'stations';
async function database() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('gim-station-scene-v1', 1);
    req.onupgradeneeded = () => req.result.createObjectStore(store);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? Error('场景缓存不可用'));
  });
}
function range(id: number) {
  return IDBKeyRange.bound([id, 0], [id, 8192]);
}
async function transaction<T>(mode: IDBTransactionMode, op: (store: IDBObjectStore) => Promise<T>) {
  const db = await database();
  try {
    const tx = db.transaction(store, mode);
    const finish = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? Error('场景缓存事务未提交'));
    });
    const work = op(tx.objectStore(store)).catch((e: unknown) => {
      try {
        tx.abort();
      } catch {
        /* already aborted */
      }
      throw e;
    });
    return (await Promise.all([work, finish]))[0];
  } finally {
    db.close();
  }
}
function request<T>(req: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? Error('场景缓存操作失败'));
  });
}
import {
  decodePage,
  encodePage,
  planPages,
  validExtent,
  type PageInfo,
  type GeometryPage,
} from './station/pages.js';
export type Header = Omit<StationScene, 'blocks' | 'directory'> & {
  generation: string;
  pages: PageInfo[];
};
function validHeader(h: Header, k: SceneKey) {
  if (
    !h ||
    h.version !== 1 ||
    h.projectId !== k.projectId ||
    h.identity !== k.identity ||
    !h.generation ||
    !Number.isSafeInteger(h.bytes) ||
    h.bytes <= 0 ||
    h.bytes > SCENE_LIMIT ||
    !Array.isArray(h.pages) ||
    !h.pages.length ||
    h.pages.length > 8192
  )
    return false;
  if (!validFocus(h)) return false;
  let total = 0,
    count = 0;
  for (const [i, p] of h.pages.entries()) {
    if (
      p.id !== i ||
      !validExtent(p.extent) ||
      !Number.isSafeInteger(p.size) ||
      p.size < 1 ||
      !Number.isInteger(p.count) ||
      p.count <= 0
    )
      return false;
    total += p.size;
    count += p.count;
  }
  return count <= 8192 && total >= h.bytes && total <= h.bytes + count * 3;
}
export interface StationStream {
  start(header: Header): PageInfo[];
  add(blocks: SceneBlock[], page: PageInfo): void;
}
type SceneBlock = StationScene['blocks'][number];
// Probe the actual committed key without cloning the directory or a page.
// A key only admits the reader. Identity, coverage and page checks still apply.
export function mayRestoreStation(key: SceneKey) {
  return transaction(
    'readonly',
    async (store) => (await request(store.getKey(key.projectId))) === key.projectId,
  );
}
export async function readStationScene(k: SceneKey, stream?: StationStream) {
  return transaction('readonly', async (store) => {
    const h = await request(store.get(k.projectId) as IDBRequest<Header>);
    if (!validHeader(h, k)) return;
    const order = stream?.start(h) ?? h.pages;
    if (order.length !== h.pages.length || new Set(order.map((p) => p.id)).size !== h.pages.length)
      throw Error('场景计划不完整');
    const blocks: SceneBlock[] = [];
    const windows = readWindows(order);
    const readNext = () => {
      const batch = windows.next();
      if (batch.done) return;
      const pages = Promise.all(
        batch.value.map((info) =>
          request(store.get([k.projectId, info.id]) as IDBRequest<GeometryPage>),
        ),
      );
      // A failed decode aborts the transaction while the next window is in flight.
      void pages.catch(() => {});
      return { infos: batch.value, pages };
    };
    let pending = readNext();
    while (pending) {
      const { infos } = pending,
        pages = await pending.pages;
      pending = readNext();
      for (const [i, info] of infos.entries()) {
        const rows = decodePage(pages[i], info, h.generation);
        blocks.push(...rows);
        stream?.add(rows, info);
      }
    }
    const directory = await request(
      store.get([k.projectId, 8192]) as IDBRequest<StationScene['directory']>,
    );
    const scene = { ...h, blocks, directory };
    return validScene(scene, k) ? scene : undefined;
  });
}
export async function writeStationScene(scene: StationScene) {
  if (!validScene(scene, scene) || !scene.directory) throw Error('场景不完整');
  const { blocks, directory, ...header } = scene;
  const generation = crypto.randomUUID(),
    pages = planPages(blocks);
  await transaction('readwrite', async (store) => {
    await request(store.delete(range(scene.projectId)));
    // Queue a bounded window before yielding to IndexedDB. The directory
    // and header still commit in the same transaction as every geometry page.
    for (const window of readWindows(pages.map((page) => page.info))) {
      await Promise.all(
        window.map((info) =>
          request(
            store.put(encodePage(generation, info, pages[info.id].blocks), [
              scene.projectId,
              info.id,
            ]),
          ),
        ),
      );
    }
    await request(store.put(directory, [scene.projectId, 8192]));
    await request(
      store.put(
        { ...header, generation, pages: pages.map((p) => p.info) } satisfies Header,
        scene.projectId,
      ),
    );
  });
}
export async function removeStationScene(id: number) {
  if (typeof indexedDB === 'undefined') return;
  await transaction('readwrite', async (store) => {
    await request(store.delete(range(id)));
    await request(store.delete(id));
  });
}

function validFocus(h: Header) {
  if (h.focus) {
    const { min, max } = h.focus;
    if (
      !Array.isArray(min) ||
      !Array.isArray(max) ||
      min.length !== 3 ||
      max.length !== 3 ||
      !validExtent([min[0], min[1], min[2], max[0], max[1], max[2]])
    )
      return false;
  }
  return true;
}
