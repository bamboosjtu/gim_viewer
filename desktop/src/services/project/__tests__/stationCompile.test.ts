import { expect, it, vi } from 'vitest';
import * as T from 'three';
import type { AppState } from '../../../app/state.js';
import type { SessionScope } from '../../../shared/sessionScope.js';
import { compileDevices, placedParts } from '../stationCompile.js';
import { deviceSlices, ownedDeviceBatch } from '../../../geometry-compiler/station/deviceBatch.js';
import { serializeDevToGlbDetailed, parseDevGlbAsset } from '../../dev-geometry/glbCacheService.js';
import type { ScenePart } from '../../../shared/stationScene.js';

function scene() {
  const root = new T.Group();
  const m = new T.Mesh(new T.BoxGeometry(), new T.MeshStandardMaterial());
  m.userData = { assemblyPath: 'sub:3', devPath: 'child.dev', referencePath: 'sub:3/solid:0' };
  m.position.y = 3;
  root.add(m);
  return root;
}
it('binds the fixed base once per template, with no scene traversal or semantic snapshot', async () => {
  const root = scene(),
    lookup = vi.fn(async (_path, visit) => visit(root));
  const state = {
    deviceLodRuntime: {
      diagnostics: { baseRepresentationsSettled: true, shown: 2 },
      baseRepresentationEvidence: () => [{ id: 'b' }, { id: 'a' }],
      useBaseTemplate: lookup,
    },
    sourceGeometry: {
      catalog: {
        occurrences: ['a', 'b'].map((id, i) => ({
          id,
          devPath: 'a.dev',
          placementMatrix: new T.Matrix4().makeTranslation(i * 2000, 0, 0).toArray(),
        })),
      },
    },
    projectSourceToViewerMatrix: new T.Matrix4().makeTranslation(4, 0, 0),
  } as unknown as AppState;
  const result: ScenePart[] = [];
  await compileDevices(
    state,
    { read: (f) => f() } as SessionScope,
    async (m) => {
      if (m.type === 'dev') result.push(...m.parts);
    },
    () => {},
  );
  expect(lookup).toHaveBeenCalledOnce();
  expect(result.map((x) => x.matrix.slice(12, 15))).toEqual([
    [4, 3, 0],
    [6, 3, 0],
  ]);
  expect(result[0].source).toMatchObject({
    placement: { root: 'a' },
    assemblyPath: 'sub:3',
    devPath: 'child.dev',
  });
  expect(result[0].template).toEqual(result[1].template);
});
it('owns transfer buffers independently of compiler resources and preserves the same source slots', () => {
  const a = scene(),
    pack = ownedDeviceBatch(a, 'a.dev', 4096);
  const result = structuredClone(pack, { transfer: [pack.bytes.buffer] });
  expect(result.parts[0].positions.buffer).toBe(result.bytes.buffer);
  const original = deviceSlices(a, 'a.dev')[0];
  for (const k of ['positions', 'normals', 'indices'] as const)
    expect(Array.from(original[k]!)).toEqual(Array.from(result.parts[0][k]!));
  expect(result.parts[0].matrix).toEqual(original.matrix);
  expect(result.parts[0].assemblyPath).toEqual(original.assemblyPath);
  expect(deviceSlices(scene(), 'a.dev')[0].template).toBe(result.parts[0].template);
  expect(() => ownedDeviceBatch(a, 'a.dev', 4)).toThrow();
});
it('returns the same STL triangle bounds with a direct compiler result and a GLB round trip', async () => {
  const files = new Map(
    Object.entries({
      'a.dev': 'SOLIDMODELS.NUM=1\nSOLIDMODEL0=a.phm',
      'a.phm': 'SOLIDS.NUM=1\nSOLIDS0=a.stl',
      'a.stl':
        'solid a\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 10 0 0\nvertex 0 10 0\nendloop\nendfacet\nendsolid a\n',
    }).map(([k, s]) => [k, new File([s], k)]),
  );
  const direct = await serializeDevToGlbDetailed('a.dev', files, { direct: true, lod: 2 });
  const old = await serializeDevToGlbDetailed('a.dev', files, { lod: 2 });
  const parsed = await parseDevGlbAsset('a.dev', old.bytes!);
  const parts = placedParts(direct.directParts!, 'a', new T.Matrix4());
  expect(parts.length).toBeGreaterThan(0);
  const box = new T.Box3();
  for (const p of parts)
    box.union(
      new T.Box3().setFromArray(p.positions).applyMatrix4(new T.Matrix4().fromArray(p.matrix)),
    );
  expect(box.max.distanceTo(new T.Box3().setFromObject(parsed!.scene).max)).toBeLessThan(0.000001);
});
