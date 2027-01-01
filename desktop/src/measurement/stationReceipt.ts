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
    objects = new Set<string>();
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
        objects.add(JSON.stringify([s.modelId, s.expressId]));
      }
    }
  }
  const dir = scene.directory;
  const eligible =
    !!dir &&
    valid &&
    roots.size === dir.base.length &&
    dir.base.every((r) => roots.has(r.id)) &&
    models.size === dir.models.length &&
    dir.models.every(([model]) => models.has(model)) &&
    triangles === scene.triangles;
  return {
    generation,
    pages,
    blocks: scene.blocks.length,
    roots: roots.size,
    models: models.size,
    objects: objects.size,
    triangles,
    eligible,
  };
}
