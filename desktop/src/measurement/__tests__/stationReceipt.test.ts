import { expect, it } from 'vitest';
import { Matrix4 } from 'three';
import { AppState } from '../../app/state.js';
import { StationPack } from '../../viewer/stationPack.js';
import { RANGE } from '../../shared/stationScene.js';
import { stationReceipt } from '../stationReceipt.js';
import { benchmarkProgress } from '../modelEvidence.js';

it('counts actual connection ranges once per model and Express ID on direct warm opens', () => {
  const pack = new StationPack();
  for (const modelId of ['a', 'a', 'b', 'c']) {
    pack.add({
      source: {
        kind: 'ifc',
        modelId,
        expressId: 17,
        connection: modelId === 'c' ? undefined : true,
      },
      matrix: new Matrix4().toArray(),
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      color: [1, 1, 1, 1],
    });
  }
  pack.ifcFiles = 3;
  const scene = pack.finish({ projectId: 1, identity: 'source' });
  scene.directory = {
    models: [
      ['a', 'a.ifc'],
      ['b', 'b.ifc'],
      ['c', 'c.ifc'],
    ],
    anchor: [],
    base: [],
    diagnostics: new Map(),
    counts: { connectionObjects: 2 },
  };
  scene.receipt = stationReceipt(scene, 'generation', 1, RANGE);
  expect(scene.receipt).toMatchObject({
    eligible: true,
    models: 3,
    objects: 3,
    connectionObjects: 2,
  });
  const state = new AppState();
  state.viewState.station = { scene, directory: scene.directory } as never;
  expect(benchmarkProgress(state).workload.connectionObjects).toBe(2);
  scene.directory.models.push(['plan', 'p.ifc'], ['site', 's.ifc']);
  scene.directory.nonMeshIfc = new Map([
    ['plan', 'plan-annotations'],
    ['site', 'spatial-only'],
  ]);
  expect(stationReceipt(scene, 'g', 1, RANGE)).toMatchObject({
    eligible: true,
    models: 3,
    planAnnotations: 1,
    spatialOnly: 1,
  });
  scene.directory.nonMeshIfc.delete('site');
  expect(stationReceipt(scene, 'g', 1, RANGE).eligible).toBe(false);
  scene.directory.nonMeshIfc.set('a', 'spatial-only');
  expect(stationReceipt(scene, 'g', 1, RANGE).eligible).toBe(false);
  scene.directory.models.length = 3;
  scene.directory.nonMeshIfc.clear();
  scene.directory.counts.connectionObjects = 3;
  expect(stationReceipt(scene, 'generation', 1, RANGE).eligible).toBe(false);
  scene.directory.counts.connectionObjects = 2;
  scene.blocks[0].ranges[2 * RANGE + 7] = 0;
  expect(stationReceipt(scene, 'generation', 1, RANGE)).toMatchObject({
    eligible: false,
    models: 2,
    connectionObjects: 1,
  });
});
