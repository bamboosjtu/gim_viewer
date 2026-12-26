import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Pinned to the published 3.4.6 ESM file. Its reader looks up the source ID
// but only records scales under newly allocated IDs. Recheck on upgrades.
const original = '26868a74ae0b8de2fb01e5c3da3e160301eb5a9abe2cf0ce7fe635ae2261cf87';

export function reuseIfcShells(source) {
  if (createHash('sha256').update(source).digest('hex') !== original) return source;
  const method = source.indexOf('  loadShellGeometry(modelID, element, mesh, geometryIndex,');
  const begin = source.indexOf('    if (this._previousGeometriesIDs.has(geometryData.id))', method);
  const end = source.indexOf('    const buffers = this.getGeometryBuffers(', begin);
  const done = source.indexOf('  }\n  getScaleHash(units)', end);
  // Keep the original ID sequence, even on hits. Only the unplaced shell
  // is shared. Each placement still registers its own transform and material.
  const lookup = `    const shellKey = geometryData.id + ":" + this.getScaleHash(units);
    if (this._previousGeometriesIDs.has(geometryData.id)) {
      const nextId = this._nextId++;
      const shared = this._previousGeometriesScales.get(shellKey);
      if (shared !== undefined) {
        geometryData.id = shared;
        this.getLocalTransform(elementTransform, transformWithoutScale, geometryData);
        return;
      }
      geometryData.id = nextId;
    }
`;
  const remember = `    if (!this._problematicGeometries.has(geometryData.id))
      this._previousGeometriesScales.set(shellKey, geometryData.id);
`;
  const buffers = source.indexOf('  getGeometryBuffers(modelID, geometryRef) {', done);
  const release = source.indexOf('    return { position, normals, index };', buffers);
  // The engine handle has been released. vertexData is the owned six-float copy.
  const measure =
    '    this._serializer.geometryProcessSettings.gimGeometryBox?.(geometryRef.geometryExpressID, vertexData);\n';
  return (
    source.slice(0, begin) +
    lookup +
    source.slice(end, done) +
    remember +
    source.slice(done, release) +
    measure +
    source.slice(release)
  );
}

// Only the conversion worker imports this variant. Never write to node_modules.
/** @returns {import('vite').Plugin} */
export function ifcImportReuse(root, version) {
  const entry = resolve(root, 'node_modules/@thatopen/fragments/dist/index.mjs').replaceAll(
    '\\',
    '/',
  );
  const id = entry + '?gim-ifc-import';
  return {
    name: 'ifc-import-reuse',
    enforce: 'pre',
    resolveId(source, importer) {
      if (
        version === '3.4.6' &&
        source === '@thatopen/fragments' &&
        importer?.split('?')[0].endsWith('/viewer/ifcConversionWorker.ts')
      )
        return id;
    },
    load(request) {
      if (request === id) return reuseIfcShells(readFileSync(entry, 'utf8'));
    },
  };
}
