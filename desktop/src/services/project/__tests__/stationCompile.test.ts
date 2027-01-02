import { expect, it, vi } from 'vitest';
import * as T from 'three';
import type { AppState } from '../../../app/state.js';
import type { SessionScope } from '../../../shared/sessionScope.js';
import { compileDevices, placedParts, createStationCompiler } from '../stationCompile.js';
import { deviceSlices, ownedDeviceBatch } from '../../../geometry-compiler/station/deviceBatch.js';
import { serializeDevToGlbDetailed, parseDevGlbAsset } from '../../dev-geometry/glbCacheService.js';
import type { ScenePart } from '../../../shared/stationScene.js';

vi.mock('../../../viewer/viewerRuntime.js', () => ({
  peekViewerRuntime: async () => ({ ctx: { ifcLoader: { settings: { wasm: {} } } } }),
}));
vi.mock('../ifcGeometrySource.js', () => ({
  getIfcBufferForEntry: async () => new Uint8Array([1]),
}));

it('uses full bounds once, forwards zero-index sources and rejects a changed frame', async () => {
  const entries = ['a', 'b'].map((modelId) => ({ modelId, path: modelId + '.ifc' }));
  const anchor = new T.Matrix4();
  const sources = entries.map(({ modelId, path }, i) => ({
    modelId,
    sourcePath: path,
    stationSceneMatrix: () => anchor.toArray(),
    index: {
      openingRelations: i ? [{ host: 1, id: 9, opening: 8 }] : [],
      objects: [
        { expressId: 1, ifcType: 'IFCPIPESEGMENT', name: '', bounds: [0, 0, 0, 10 + i, 0, 0] },
      ],
    },
  }));
  const state = {
    currentIfcEntries: entries,
    sourceGeometry: { catalog: null },
    substationConnectionPreview: { diagnostics: { objects: 2 } },
    ifc: {
      loadedModels: new Map(),
      regionalRuntimes: new Map(sources.map((s) => [s.modelId, s])),
      attachmentDigests: new Map(),
    },
  } as unknown as AppState;
  const scope = { read: (f) => f(), isCurrent: () => true } as SessionScope;
  const send = vi.fn(async (m: import('../../../shared/stationScene.js').StationRequest) => {
    if (m.type === 'ifc' && m.modelId === 'b') anchor.makeTranslation(1, 0, 0);
  });
  const publish = () =>
    createStationCompiler(state, scope, send, vi.fn(), { projectId: 1, identity: 'id' })(
      () => true,
    );
  await expect(publish()).rejects.toThrow(/坐标/);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({ modelId: 'a', connections: new Set([1]) }),
  );
  expect(send).toHaveBeenLastCalledWith(
    expect.objectContaining({ modelId: 'b', referenceSpan: 11 }),
  );
  sources[1].index.objects.length = 0;
  await expect(publish()).rejects.toThrow(/连接构件/);
  expect(send).toHaveBeenLastCalledWith(
    expect.objectContaining({ modelId: 'b', indexedObjects: 0 }),
  );
});

it('shares large buffers within each acknowledged slice batch without duplicating roots', async () => {
  const group = new T.Group();
  for (let i = 0; i < 2; i++) {
    const geometry = new T.BufferGeometry();
    geometry.setAttribute('position', new T.BufferAttribute(new Float32Array(600003), 3));
    group.add(new T.Mesh(geometry, new T.MeshStandardMaterial()));
  }
  const rows = ['a', 'b', 'c'].map((id) => ({ id, devPath: 'shared.dev' }));
  const state = {
    deviceLodRuntime: {
      diagnostics: { baseRepresentationsSettled: true, shown: rows.length },
      baseRepresentationEvidence: () => rows,
      useStationTemplate: vi.fn(async (_p, _l, visit) => visit(group, 'complete')),
    },
    sourceGeometry: { catalog: { occurrences: rows } },
    projectSourceToViewerMatrix: new T.Matrix4(),
  } as unknown as AppState;
  const batches: number[] = [];
  await compileDevices(
    state,
    { read: (f) => f() } as SessionScope,
    async (m) => {
      if (m.type !== 'dev') throw Error('unexpected message');
      batches.push(m.roots);
      expect(new Set(m.parts.map((p) => p.positions.buffer)).size).toBe(1);
      expect(m.parts.map((p) => p.source.kind === 'dev' && p.source.placement.root)).toEqual([
        'a',
        'b',
        'c',
      ]);
    },
    vi.fn(),
  );
  expect(batches).toEqual([3, 0]);
});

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
    lookup = vi.fn(async (_path, _level, visit) => visit(root, 'complete'));
  const state = {
    deviceLodRuntime: {
      diagnostics: { baseRepresentationsSettled: true, shown: 2 },
      baseRepresentationEvidence: () => [{ id: 'b' }, { id: 'a' }],
      useStationTemplate: lookup,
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

import { keepsSources, stationDemand } from '../stationQuality.js';
it('derives stable first view demand from physical placements, only allowing L2 on explicit demand', () => {
  const eye = new T.Matrix4();
  const base = Array.from({ length: 60 }, (_, i) => ({
    id: String(i),
    sha: 'sha',
    status: 'complete',
    matrix: eye.toArray(),
    bounds: [0, 0, 0, 10, 8, 4],
  }));
  const groups = new Map(base.map((r) => [r.id, [r]]));
  const initial = stationDemand(groups, base, eye, false);
  expect(initial.size).toBe(48);
  expect([...initial.values()].every((r) => r.level === 1)).toBe(true);
  const fine = stationDemand(groups, base, eye, true);
  expect([...fine.values()].filter((r) => r.level === 2)).toHaveLength(12);
  expect([...stationDemand(new Map([...groups].reverse()), base, eye, true)]).toEqual([...fine]);
});
it('rejects a fine result which drops a source or has an empty mesh', () => {
  const a = deviceSlices(scene(), 'a');
  expect(keepsSources(a, a)).toBe(true);
  expect(keepsSources(a, [{ ...a[0], assemblyPath: 'other' }])).toBe(false);
  expect(keepsSources(a, [{ ...a[0], indices: new Uint16Array() }])).toBe(false);
});
it('keeps the entire base placement when its detail request fails', async () => {
  const quality = { fine: true, levels: new Map(), requested: 0, failed: 0 };
  const useStationTemplate = vi.fn(async (_p, level, visit) => {
    if (level === 2) throw Error('unavailable');
    visit(scene(), 'complete');
  });
  const m = new T.Matrix4();
  const state = {
    projectSourceToViewerMatrix: m,
    sourceGeometry: { catalog: { occurrences: [{ id: 'root', devPath: 'one' }] } },
    deviceLodRuntime: {
      diagnostics: { shown: 1, baseRepresentationsSettled: true },
      useStationTemplate,
      baseRepresentationEvidence: () => [
        { id: 'root', matrix: m.toArray(), bounds: [0, 0, 0, 1, 1, 1] },
      ],
    },
  } as unknown as AppState;
  const sent = vi.fn();
  expect(
    await compileDevices(
      state,
      { read: (f) => f(), isCurrent: () => true } as SessionScope,
      sent,
      () => {},
      quality,
    ),
  ).toBe(1);
  expect(sent.mock.calls[0][0].parts[0].source.placement.root).toBe('root');
  expect(quality).toMatchObject({ failed: 1, requested: 1 });
  expect(quality.levels.size).toBe(0);
});

function stagedStation() {
  const matrix = new T.Matrix4();
  const entries = ['small', 'far'].map((modelId) => ({ modelId, path: modelId + '.ifc' }));
  const loadedModels = new Map();
  const sources = new Map(
    entries.map(({ modelId, path }, i) => [
      modelId,
      {
        modelId,
        sourcePath: path,
        stationSceneMatrix: () => matrix.toArray(),
        index: {
          unitScale: 1,
          openingRelations: i ? [] : [{ host: 1, id: 2, opening: 3 }],
          objects: [
            { expressId: 1, ifcType: 'IFCWALL', name: '', bounds: [0, 0, 0, i ? 250 : 10, 0, 0] },
          ],
        },
      },
    ]),
  );
  const committed = new Map();
  const diagnostics = {
    baseRepresentationsSettled: false,
    shown: 1,
    pending: 0,
    viewPendingOccurrences: 0,
  };
  const state = {
    currentIfcEntries: entries,
    sourceGeometry: { catalog: { occurrences: [{ id: 'one', devPath: 'x' }] } },
    projectSourceToViewerMatrix: new T.Matrix4(),
    deviceLodRuntime: {
      diagnostics,
      baseRepresentationEvidence: () => [{ id: 'one' }],
      useStationTemplate: async (_: string, __: number, visit: (g: T.Group) => void) =>
        visit(scene()),
    },
    ifc: { loadedModels, regionalRuntimes: committed, attachmentDigests: new Map() },
    engineering: { treeStatus: 'ready', snapshot: {} },
  } as unknown as AppState;
  const sent: import('../../../shared/stationScene.js').StationRequest[] = [];
  let current = true;
  const scope = { read: (f) => f(), isCurrent: () => current } as SessionScope;
  const step = createStationCompiler(
    state,
    scope,
    async (m) => {
      sent.push(m);
    },
    () => {},
    { projectId: 1, identity: 'id' },
  );
  return {
    step,
    matrix,
    sent,
    diagnostics,
    loadedModels,
    committed,
    state,
    sources,
    cancel: () => {
      current = false;
    },
  };
}
it.each([true, false])(
  'prepares ready sources only once and commits after both tracks, DEV first = %s',
  async (devFirst) => {
    const { step, sent, diagnostics, loadedModels, committed, sources } = stagedStation();
    diagnostics.baseRepresentationsSettled = devFirst;
    loadedModels.set('small', {});
    committed.set('small', sources.get('small'));
    await step(() => false);
    expect(sent.map((x) => x.type)).toEqual(devFirst ? ['dev'] : []);
    loadedModels.set('far', {});
    await step(() => false);
    expect(sent.filter((x) => x.type === 'ifc')).toHaveLength(0);
    committed.set('far', sources.get('far'));
    await step(() => false);
    await step(() => false);
    expect(sent.filter((x) => x.type === 'ifc')).toHaveLength(2);
    expect(sent).toContainEqual(expect.objectContaining({ modelId: 'small', referenceSpan: 250 }));
    expect(sent.some((x) => x.type === 'save')).toBe(false);
    diagnostics.baseRepresentationsSettled = true;
    await step(() => true);
    expect(sent.filter((x) => x.type === 'dev')).toHaveLength(1);
    expect(sent[sent.length - 1]).toMatchObject({ type: 'save', devRoots: 1, ifcFiles: 2 });
  },
);
it('discards a staged station after cancellation, a changed placement or a missing source', async () => {
  for (const cause of ['cancel', 'shift', 'missing']) {
    const { step, sent, loadedModels, committed, sources, matrix, cancel } = stagedStation();
    loadedModels.set('far', {});
    committed.set('far', sources.get('far'));
    await step(() => false);
    committed.set('small', sources.get('small'));
    if (cause === 'cancel') cancel();
    if (cause === 'shift') matrix.makeTranslation(1, 2, 3);
    if (cause === 'missing') committed.delete('small');
    await expect(step(() => true)).rejects.toThrow(
      cause === 'cancel' ? /切换/ : cause === 'shift' ? /坐标/ : /来源/,
    );
    expect(sent.some((x) => x.type === 'save')).toBe(false);
  }
});

it('uses an immutable source copy once, only for the matching IFC entry before transfer', async () => {
  const { step, committed, sources, sent, diagnostics } = stagedStation();
  const input = new Uint8Array([7, 8, 9]);
  step.offer('far', 'far.ifc', input);
  input.fill(0);
  committed.set('far', sources.get('far'));
  await step(() => false);
  expect(sent[0]).toMatchObject({ type: 'ifc', modelId: 'far', bytes: new Uint8Array([7, 8, 9]) });
  committed.set('small', sources.get('small'));
  diagnostics.baseRepresentationsSettled = true;
  await step(() => true);
  expect(sent.filter((m) => m.type === 'ifc')).toHaveLength(2);
  expect(sent).toContainEqual(
    expect.objectContaining({ modelId: 'small', bytes: new Uint8Array([1]) }),
  );
});

it('prioritizes the first tree over the last cache read without waiting on a failed tree', async () => {
  const { step, committed, sources, state, diagnostics, sent } = stagedStation();
  diagnostics.baseRepresentationsSettled = true;
  state.engineering.treeStatus = 'loading';
  for (const [id, source] of sources) committed.set(id, source);
  expect(await step(() => true)).toBe(false);
  expect(sent).toHaveLength(0);
  state.engineering.treeStatus = 'error';
  expect(await step(() => true)).toBe(true);
  expect(sent[sent.length - 1].type).toBe('save');
});
