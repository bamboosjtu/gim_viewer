import { copyFileSync,mkdirSync,mkdtempSync,writeFileSync,symlinkSync } from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {workspaceTemp} from '../../scripts/with-workspace-temp.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {dependencyCycles, packageBoundaryError} from './package-boundaries.mjs';
test('package imports need declared dependencies and cannot bypass exports through source paths',()=>{
  const dependencies={
    '@gim/gim-primitives':'file:../packages/gim-primitives',
    '@gim/contracts-native':'file:../packages/contracts-native',
  };
  assert.equal(packageBoundaryError('@gim/gim-primitives/kvParser.js',dependencies),null);
  assert.equal(packageBoundaryError('@gim/contracts-native',dependencies),null);
  for(const path of ['../../../packages/gim-primitives/src/kvParser.js','@gim/powerline-core','@gim/measurement-core/source','@gim/gim-primitives/src/kvParser.js','@gim/contracts-native/../private'])assert.ok(packageBoundaryError(path,dependencies),path);
});

test('finds transitive eager cycles but accepts dependencies shared by multiple consumers', () => {
  const graph = new Map([['entry', ['a', 'b']], ['a', ['b']], ['b', []]]);
  assert.deepEqual(dependencyCycles(graph), []);
  graph.get('b').push('a');
  assert.deepEqual(dependencyCycles(graph), [['a', 'b', 'a']]);
});

test('desktop source and bridge can only consume a declared shared package export',()=>{
 const root=mkdtempSync(join(workspaceTemp,'desktop-package-'));
 const file=(name,text)=>{const path=join(root,name);mkdirSync(dirname(path),{recursive:true});writeFileSync(path,text);};
 file('desktop/package.json',JSON.stringify({dependencies:{'@gim/example':'file:../packages/example'}}));
 file('packages/example/package.json',JSON.stringify({name:'@gim/example',exports:{'./api':'./src/api.ts'}}));
 file('packages/example/src/api.ts','export {};');file('app/package.json','{}');file('app/src/main.ts','export {};');
 mkdirSync(join(root,'desktop/node_modules'));symlinkSync(resolve('node_modules/typescript'),join(root,'desktop/node_modules/typescript'),'junction');
 mkdirSync(join(root,'scripts'));const entry=join(root,'scripts/check-workspace-boundaries.mjs');copyFileSync(resolve('../scripts/check-workspace-boundaries.mjs'),entry);
 const run=()=>spawnSync(process.execPath,[entry,'desktop'],{cwd:root,encoding:'utf8'});
 file('desktop/src/main.ts',"import '@gim/example/api';");file('desktop/bridge/service.ts',"export * from '@gim/example/api';");
 const valid=run();assert.equal(valid.status,0,valid.stderr);
 file('desktop/src/main.ts',"export type T=import('@gim/example/private').T;");file('desktop/bridge/service.ts',"export * from '@gim/example/missing';");
 const invalid=run();assert.equal(invalid.status,1);assert.match(invalid.stderr,/undeclared or private package export @gim\/example\/private/);assert.match(invalid.stderr,/undeclared or private package export @gim\/example\/missing/);
});
