import { expect, it } from 'vitest';
import { deviceTemplateCacheKey } from '../devLodIdentity.js';
import {
  encodeSourceGeometryCache,
  decodeSourceGeometryCache,
  sourceGeometryCacheEntry,
} from '../sourceGeometryCache.js';
import { matrixPolicy } from '../../../shared/matrixPolicy.js';

it('keeps matrix evidence on warm restoration and separates forced and inferred template/cache identities', async () => {
  const rows = {
    occurrences: [],
    diagnostics: [],
    matrixLayout: 'a3-21-example' as const,
    matrixEvidence: { project: 0, appendix: 1, ambiguous: 2, invalid: 0 },
  };
  const out = await encodeSourceGeometryCache('s', rows);
  const restored = decodeSourceGeometryCache(out!, 's', new Map());
  expect(restored).toEqual(rows);
  const modes = ['auto', 'project-column-major', 'a3-21-example'] as const;
  expect(new Set(modes.map((m) => sourceGeometryCacheEntry('s', m))).size).toBe(3);
  const keys = modes.map((matrixMode) =>
    deviceTemplateCacheKey('s', 'a.dev', 0, matrixPolicy({ matrixMode }, { catalog: restored })),
  );
  expect(new Set([...keys, deviceTemplateCacheKey('s', 'a.dev', 0)]).size).toBe(4);
});
