import { test } from 'node:test';
import assert from 'node:assert/strict';
import { warmStationCoverage } from './profiles.mjs';
test('only actual full page coverage with matched source evidence can prove a direct warm hit', () => {
  const evidence = {
    stationDraw: {
      bytes: 1024,
      roots: 1,
      ifcFiles: 1,
      triangles: 7,
      receipt: {
        eligible: true,
        generation: 'x',
        pages: 2,
        blocks: 3,
        roots: 1,
        models: 1,
        triangles: 7,
      },
    },
    contentEvidence: { complete: true },
    progress: { workload: { shown: 1, devSources: 1, ifcSources: 1, pending: 0, failed: 0 } },
  };
  assert.equal(warmStationCoverage(evidence).valid, true);
  for (const patch of [
    { eligible: false },
    { models: 0 },
    { pages: 0 },
    { triangles: 6 },
    { generation: '' },
    { roots: 2 },
  ]) {
    const altered = structuredClone(evidence);
    Object.assign(altered.stationDraw.receipt, patch);
    assert.equal(warmStationCoverage(altered).valid, false);
  }
  evidence.contentEvidence.complete = false;
  assert.equal(warmStationCoverage(evidence).valid, false);
  evidence.contentEvidence.complete = true;
  evidence.stationDraw.ifcFiles = evidence.progress.workload.ifcSources = 3;
  Object.assign(evidence.stationDraw.receipt, { spatialOnly: 1, planAnnotations: 1 });
  assert.equal(warmStationCoverage(evidence).valid, false);
  Object.assign(evidence.stationDraw, { spatialOnly: 1, planAnnotations: 1 });
  assert.equal(warmStationCoverage(evidence).valid, true);
  evidence.stationDraw.receipt.models = 0;
  assert.equal(warmStationCoverage(evidence).valid, false);
});
