import { expect, it, vi } from 'vitest';
import * as T from 'three';
import { DevInstanceBatches } from '../../../viewer/devInstanceBatches.js';
import { highlightModGroups, resetModHighlight } from '../../../viewer/highlight.js';
import { DevGlbTemplate } from '../devGlbTemplateRuntime.js';
import {
  encodeSceneTemplate,
  packScene,
  sceneDirectory,
  restoreSceneTemplate,
} from '../devSceneCodec.js';
import type { TemplateRow } from '../devLodTypes.js';
import { createDevLodDiagnostics } from '../devLodDiagnostics.js';
import { DevSceneCache } from '../devSceneCache.js';
import { readDevArtifactBatch } from '@desktop/devLodCache.js';

vi.mock('@desktop/devLodCache.js', () => ({ readDevArtifactBatch: vi.fn() }));
function fixture() {
  const root = new T.Group(),
    part = new T.Group(),
    geo = new T.BoxGeometry(2, 2, 2);
  part.userData = { assemblyPath: 'PHM/solid4', devPath: 'nested.dev', referencePath: 'ref.mod' };
  part.position.set(0, 2, 0);
  part.add(new T.Mesh(geo, new T.MeshStandardMaterial({ color: 0x966411, roughness: 0.7 })));
  root.add(part);
  const entries = [2, 6, 10, 160, 164, 168].map((x, i) => ({
    instanceKey: 'dev#' + i,
    rootOccurrence: 'root' + i,
    devPath: 'a.dev',
    placementMatrix: new T.Matrix4().makeTranslation(x * 1000, 0, 0).toArray(),
  }));
  const template = new DevGlbTemplate('a.dev', root);
  const row = {
    template,
    bounds: template.bounds,
    status: 'partial',
    sha: 'a'.repeat(64),
    diagnostics: { status: 'partial', simplifiedBooleans: 2 },
  } as TemplateRow;
  const bytes = packScene([encodeSceneTemplate('key', row, entries)]);
  const read = () => sceneDirectory(bytes).get('key')!;
  return { row, entries, read, bytes };
}
it('restores the original assembly, pick hint and material while keeping spatial cells independent', async () => {
  const { entries, read, row } = fixture(),
    d = restoreSceneTemplate(read(), entries);
  const t = new DevGlbTemplate('a.dev', d.scene, undefined, d);
  expect(t.bounds.equals(row.bounds)).toBe(true);
  const scene = new T.Group(),
    adapter = new DevInstanceBatches(scene, true);
  const groups = entries.map((e) => {
    const g = t.createPlacement(e);
    scene.add(g);
    adapter.add(g);
    return g;
  });
  await Promise.resolve();
  expect(adapter.statistics).toMatchObject({ batches: 2, batchedMeshes: 6, avoidedMeshDraws: 4 });
  const pick = () => adapter.pick(new T.Raycaster(new T.Vector3(6, 2, 5), new T.Vector3(0, 0, -1)));
  expect(pick()).toMatchObject({
    rootOccurrence: 'root1',
    instanceKey: 'dev#1',
    distance: 4,
    hint: { assemblyPath: 'PHM/solid4', devPath: 'nested.dev' },
  });
  const part = groups[1].children[0].children[0],
    mesh = part.children[0] as T.Mesh;
  const mat = mesh.material,
    state = { selection: { highlightedModState: null, selectionDecorationCleanup: null } } as any;
  highlightModGroups(state, [part]);
  expect(mesh.material).not.toBe(mat);
  expect(adapter.statistics.batchedMeshes).toBe(5);
  expect(pick()?.rootOccurrence).toBe('root1');
  resetModHighlight(state);
  expect(mesh.material).toBe(mat);
  adapter.remove(groups[1]);
  groups[1].removeFromParent();
  expect(pick()).toBeNull();
  const fine = t.createPlacement(entries[1]);
  scene.add(fine);
  adapter.add(fine, false);
  expect(pick()?.hint.assemblyPath).toBe('PHM/solid4');
  adapter.remove(fine);
  fine.removeFromParent();
  adapter.add(groups[1]);
  scene.add(groups[1]);
  await Promise.resolve();
  expect(adapter.statistics.batchedMeshes).toBe(6);
  adapter.release();
  t.dispose();
  row.template.dispose();
});
it('rejects an incomplete record, a changed root, placement drift and invalid typed array ranges', () => {
  const f = fixture();
  expect(() => sceneDirectory(f.bytes.slice(0, -1))).toThrow();
  const bad = f.read();
  bad.recipe.geometry[0].attributes[0][1][1] = f.bytes.length;
  expect(() => restoreSceneTemplate(bad, f.entries)).toThrow();
  f.entries[0].placementMatrix[12] += 1;
  expect(() => restoreSceneTemplate(f.read(), f.entries)).toThrow();
  f.entries[0].rootOccurrence = 'other';
  expect(() => restoreSceneTemplate(f.read(), f.entries)).toThrow();
  f.row.template.dispose();
});
it('publishes at base settlement, deduplicates the shard read and refuses a stale session', async () => {
  const f = fixture(),
    store = new Map(),
    diagnostics = createDevLodDiagnostics();
  let current = true;
  const host = {
    current: () => current,
    diagnostics,
    session: { sourceSha256: 'f'.repeat(64) },
    key: (dev: string) => dev,
    persistArtifact: async (_: string, key: string, v: unknown) => {
      store.set(key, { status: 'hit', value: v });
    },
  } as any;
  const make = () => new DevSceneCache(host, () => f.entries.map((entry) => ({ entry })) as any);
  vi.mocked(readDevArtifactBatch).mockImplementation(async () => store);
  const cold = make();
  expect(await cold.restore('a.dev', 'key')).toBeUndefined();
  cold.capture('a.dev', 'key', f.row);
  expect(store.size).toBe(0);
  cold.finish();
  expect(store.size).toBe(1);
  const warm = make();
  const hit = await warm.restore('a.dev', 'key');
  expect(hit?.status).toBe('partial');
  expect(hit?.diagnostics.simplifiedBooleans).toBe(2);
  expect(diagnostics.sceneCache.restored).toBe(1);
  const late = make().restore('a.dev', 'key');
  current = false;
  expect(await late).toBeUndefined();
  hit?.template.dispose();
  f.row.template.dispose();
  warm.close();
});
