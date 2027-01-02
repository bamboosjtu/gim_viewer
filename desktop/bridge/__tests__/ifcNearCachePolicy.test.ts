import { expect, it } from 'vitest';
import {
  estimateArtifactBytes,
  isNearArtifactKey,
  planNearArtifacts,
  IFC_NEAR_CACHE_LIMITS,
} from '../ifcNearCachePolicy.js';
it('accounts shared typed-array backing storage once without expanding mesh vertices', () => {
  const buffer = new ArrayBuffer(1024);
  const value = { a: new Float32Array(buffer), b: new Uint32Array(buffer) };
  expect(estimateArtifactBytes(value)).toBe(1060);
  const cyclic: any = { mesh: buffer };
  cyclic.self = cyclic;
  expect(estimateArtifactBytes(cyclic)).toBe(1072);
});
it('limits only near templates and properties, leaving far artifacts in their existing domain', () => {
  expect(isNearArtifactKey('far|sha|steel.ifc')).toBe(false);
  expect(isNearArtifactKey('far|sha|steel.ifc|near-templates-v1|42')).toBe(true);
  expect(isNearArtifactKey('far|sha|steel.ifc|properties|42')).toBe(true);
});

it('keeps far data outside the near quota and protects the newest properties', () => {
  const rows = Array.from({ length: IFC_NEAR_CACHE_LIMITS.entries + 1 }, (_, index) => ({
    key: 'source|properties|' + index,
    value: index,
  }));
  const planned = planNearArtifacts([...rows, { key: 'far|model', value: new Uint8Array(10) }]);
  expect(planned).toHaveLength(rows.length);
  expect(planned[0]).toMatchObject({ ...rows[0], admit: false });
  expect(planned.slice(1).every((row) => row.admit)).toBe(true);
  expect(planned[1].bytes).toBe(rows[1].key.length * 2 + 8);
});
it('counts shared buffers only once within each near geometry payload', () => {
  const key = 'model|near-templates-v1|10';
  const bytes = new Uint8Array(12);
  const [row] = planNearArtifacts([{ key, value: [bytes, bytes.subarray(1)] }]);
  expect(row).toMatchObject({ admit: true, bytes: key.length * 2 + 24 + 12 });
});
