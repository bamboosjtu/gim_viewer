import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { resolve } from 'node:path';
import { ifcImportReuse, reuseIfcShells } from './ifc-import-reuse.mjs';

test('only the reviewed Fragments ESM importer in the conversion worker is adapted', () => {
  const root = resolve(import.meta.dirname, '..');
  const pkg = resolve(root, 'node_modules/@thatopen/fragments');
  const { version } = JSON.parse(readFileSync(resolve(pkg, 'package.json'), 'utf8'));
  const plugin = ifcImportReuse(root, version);
  const worker = '/src/viewer/ifcConversionWorker.ts';
  const name = '@thatopen/fragments';
  const id = plugin.resolveId(name, worker);
  assert.ok(id, 'Review the upstream scale lookup before changing the pinned importer');
  assert.equal(plugin.resolveId(name, '/src/viewer/ifcConversion.ts'), undefined);
  assert.equal(plugin.resolveId('web-ifc', worker), undefined);
  assert.equal(ifcImportReuse(root, 'other').resolveId(name, worker), undefined);
  const original = readFileSync(resolve(pkg, 'dist/index.mjs'), 'utf8');
  assert.equal(plugin.load(id.split('?')[0]), undefined);
  assert.notEqual(plugin.load(id), original);
  assert.equal(reuseIfcShells(original + ' '), original + ' ');
});
