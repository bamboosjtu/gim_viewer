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
type Header = Omit<StationScene, 'blocks'> & { pages: number };
export async function readStationScene(k: SceneKey) {
  return transaction('readonly', async (store) => {
    const h = await request(store.get(k.projectId) as IDBRequest<Header | undefined>);
    if (
      !h ||
      h.projectId !== k.projectId ||
      h.identity !== k.identity ||
      h.bytes > SCENE_LIMIT ||
      !Number.isInteger(h.pages) ||
      h.pages < 1 ||
      h.pages > 8192
    )
      return;
    const blocks: StationScene['blocks'] = [];
    let bytes = 0;
    for (let i = 0; i < h.pages; i++) {
      const page = await request(store.get([k.projectId, i]) as IDBRequest<StationScene['blocks']>);
      if (!Array.isArray(page) || blocks.length + page.length > 8192) return;
      for (const b of page) bytes += b.data.byteLength;
      if (bytes > h.bytes) return;
      blocks.push(...page);
    }
    const scene = { ...h, blocks };
    return validScene(scene, k) ? scene : undefined;
  });
}
export async function writeStationScene(scene: StationScene) {
  if (!validScene(scene, scene)) throw Error('场景不完整');
  const { blocks, ...header } = scene;
  await transaction('readwrite', async (store) => {
    await request(store.delete(range(scene.projectId)));
    let pages = 0,
      start = 0,
      bytes = 0;
    for (const [i, b] of blocks.entries()) {
      bytes += b.data.byteLength;
      if (bytes < 24 * 1024 * 1024 && i + 1 < blocks.length) continue;
      await request(store.put(blocks.slice(start, i + 1), [scene.projectId, pages++]));
      start = i + 1;
      bytes = 0;
    }
    await request(store.put({ ...header, pages }, scene.projectId));
  });
}
export async function removeStationScene(id: number) {
  if (typeof indexedDB === 'undefined') return;
  await transaction('readwrite', async (store) => {
    await request(store.delete(range(id)));
    await request(store.delete(id));
  });
}
