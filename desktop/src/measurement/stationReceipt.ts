import type { StationPack } from '../viewer/stationPack.js';
type StationScene = ReturnType<StationPack['finish']>;
/** Diagnostic builds only. Verify decoded ownership ranges rather than counting a manifest as a hit. */
export function stationReceipt(
  scene: StationScene,
  generation: string,
  pages: number,
  stride: number,
): NonNullable<StationScene['receipt']> {
  const roots = new Set<string>(),
    models = new Set<string>(),
    objects = new Set<string>(),
    connections = new Set<string>();
  let triangles = 0,
    valid = true;
  for (const b of scene.blocks) {
    for (const [i, s] of b.sources.entries()) {
      const at = i * stride,
        start = b.ranges[at + 6],
        count = b.ranges[at + 7];
      if (!(count > 0 && start >= 0 && start + count <= b.indices)) {
        valid = false;
        continue;
      }
      if (b.kind !== 'line') triangles += count / 3;
      if (s.kind === 'dev') roots.add(s.placement.root);
      else {
        models.add(s.modelId);
        const key = JSON.stringify([s.modelId, s.expressId]);
        objects.add(key);
        if (s.connection) connections.add(key);
      }
    }
  }
  const dir = scene.directory;
  const nonMesh = dir?.nonMeshIfc ?? new Map<string, 'spatial-only' | 'plan-annotations'>();
  let spatialOnly = 0,
    planAnnotations = 0;
  for (const [id, kind] of nonMesh) {
    if (models.has(id)) valid = false;
    if (kind === 'spatial-only') spatialOnly++;
    else if (kind === 'plan-annotations') planAnnotations++;
    else valid = false;
  }
  const eligible =
    !!dir &&
    valid &&
    roots.size === dir.base.length &&
    dir.base.every((r) => roots.has(r.id)) &&
    models.size + nonMesh.size === dir.models.length &&
    new Set(dir.models.map(([id]) => id)).size === dir.models.length &&
    dir.models.every(([model]) => models.has(model) || nonMesh.has(model)) &&
    connections.size === dir.counts.connectionObjects &&
    triangles === scene.triangles;
  return {
    generation,
    pages,
    blocks: scene.blocks.length,
    roots: roots.size,
    models: models.size,
    spatialOnly,
    planAnnotations,
    objects: objects.size,
    connectionObjects: connections.size,
    triangles,
    eligible,
  };
}
