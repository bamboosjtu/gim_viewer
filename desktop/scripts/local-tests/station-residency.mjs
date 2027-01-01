/** Local runNative exercise only. Count submitted data by source and actual LOD.
 * Keep addresses in the WebView. Never persist a path or an occurrence name. */
export async function compareStationResidency() {
  const state = globalThis.__gimAppState;
  const runtime = state.deviceLodRuntime;
  if (!runtime || state.viewState.station) throw Error('Open the ordinary warm viewer first');
  const request = (r) =>
    new Promise((resolve, reject) => {
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error ?? Error('Cannot read scene'));
    });
  const db = await request(indexedDB.open('gim-station-scene-v1'));
  const get = (key) => request(db.transaction('stations').objectStore('stations').get(key));
  const id = state.currentProjectId;
  const reference = new Map();
  let ifcTriangles = 0;
  let stored;
  try {
    const h = await get(id);
    if (
      !h?.directory ||
      !state.currentSourceSha256 ||
      !JSON.parse(h.identity).includes(state.currentSourceSha256)
    )
      throw Error('Run requires a matching local scene');
    stored = h.triangles;
    for (let i = 0; i < h.pages; i++) {
      for (const b of await get([id, i])) {
        for (const [j, s] of b.sources.entries()) {
          const triangles = b.kind === 'line' ? 0 : b.ranges[j * 10 + 7] / 3;
          if (s.kind === 'ifc') ifcTriangles += triangles;
          else reference.set(s.placement.root, (reference.get(s.placement.root) ?? 0) + triangles);
        }
      }
    }
  } finally {
    db.close();
  }
  const lods = [0, 1, 2].map(() => ({ roots: 0, changed: 0, triangles: 0, delta: 0 }));
  let unknown = 0;
  runtime.forEachLoadedRoot((key, root, lod) => {
    let n = 0;
    root.traverse((o) => {
      if (o.isMesh) n += (o.geometry.index?.count ?? o.geometry.attributes.position.count) / 3;
    });
    const old = reference.get(key);
    if (old === undefined) {
      unknown++;
      return;
    }
    reference.delete(key);
    const row = lods[lod];
    row.roots++;
    row.triangles += n;
    row.delta += n - old;
    if (old !== n) row.changed++;
  });
  return {
    stored,
    ifcTriangles,
    lods,
    absent: reference.size,
    unknown,
    projected: ifcTriangles + lods.reduce((n, r) => n + r.triangles, 0),
  };
}
