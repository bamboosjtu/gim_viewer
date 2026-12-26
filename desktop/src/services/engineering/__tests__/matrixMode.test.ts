// @vitest-environment node
import { it, expect } from 'vitest';
import { createEngineeringWorkerHandler } from '../engineeringWorkerHandler.js';
import { decodeSourceGeometryCache } from '../../../infrastructure/cache/sourceGeometryCache.js';
import { parseWorkerXmlMod } from '../../../gim/geometry/xmlModWorkerParser.js';
import { matrixPolicy } from '../../../shared/matrixPolicy.js';

const paths = ['project.cbm', 'a.dev'];
const transform = '0,-1,0,40,1,0,0,5,0,0,1,2,0,0,0,1';
const xml =
  '<Device><Entities><Entity ID="1"><Cuboid L="2" W="2" H="4"/><TransformMatrix Value="0,-1,0,0,1,0,0,0,0,0,1,0,0,0,0,1"/></Entity></Entities></Device>';

it('keeps the same layout from physical extraction through warm inputs and isolates overrides', async () => {
  const handle = createEngineeringWorkerHandler();
  for (const matrixMode of ['auto', 'project-column-major', 'a3-21-example', 'auto'] as const) {
    const invalid = matrixMode === 'project-column-major';
    await handle({ type: 'init', scope: 'fixture', paths, matrixMode });
    const texts = ['OBJECTMODELPOINTER=a.dev\nTRANSFORMMATRIX=' + transform, 'SYMBOLNAME=Test'];
    await handle({
      type: 'files',
      files: paths.map((path, i) => ({ path, blob: new Blob([texts[i]]) })),
    });
    const cold = await handle({ type: 'extract-geometry', retainForCache: true });
    if (cold.type !== 'geometry') throw Error('No geometry response');
    const packed = await handle({ type: 'encode-geometry-cache' });
    if (packed.type !== 'geometry-cache' || !packed.bytes) throw Error('No physical cache');
    const catalog = decodeSourceGeometryCache(
      packed.bytes,
      'fixture',
      new Map(paths.map((p) => [p, true])),
    );
    expect(catalog).toEqual(cold.catalog);
    expect(catalog.occurrences[0].placementMatrix.slice(12, 15)).toEqual(
      invalid ? [0, 0, 0] : [40, 5, 2],
    );
    expect(catalog.diagnostics).toHaveLength(invalid ? 1 : 0);
    const policy = matrixPolicy({ matrixMode }, { catalog });
    expect(
      parseWorkerXmlMod(xml, 'MOD/a.mod', undefined, policy).entities[0].transformMatrix[1],
    ).toBe(invalid ? -1 : 1);
  }
});
