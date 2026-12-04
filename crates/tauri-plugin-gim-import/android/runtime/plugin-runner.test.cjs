'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const script = readFileSync(path.join(__dirname, '../src/main/assets/gim-plugin-runner.cjs'), 'utf8');
const job = {
  entry: `module.exports.createRuntime = async ({readResource, readSettings}) => ({
    async query(request, signal, progress) {
      const project = await readSettings('project');
      const note = await readResource('note.txt');
      progress(1);
      return [{key:'1', values:{name:project.title + ':' + note.toString('utf8')}}];
    },
    async dispose() {}
  });`,
  settings: { installation: {}, project: { title: 'Example' } },
  resources: { 'note.txt': Buffer.from('asset').toString('base64') },
  request: { pluginId: 'sample.notes', installationId: 'local-1', inputs: {} },
};

function run(payload) {
  // The production JNI passes two private descriptors as Node -e script arguments.
  const child = spawnSync(process.execPath, ['-e', script, '--', '0', '1'], {
    input: JSON.stringify(payload), encoding: 'utf8', timeout: 10000,
  });
  assert.equal(child.status, 0, child.stderr);
  return child.stdout.trim().split('\n').map(line => JSON.parse(line));
}

test('Android bootstrap sends scoped settings, resources, progress and final rows across the descriptor', () => {
  assert.deepEqual(run(job), [{pages:1}, {ok:true, rows:[{key:'1', values:{name:'Example:asset'}}]}]);
  assert.deepEqual(run({...job, probe:true}), [{ok:true, rows:[]}]);
  assert.deepEqual(run({...job, test:true}), [{ok:false, code:'unsupported'}]);
});

test('Android bootstrap sends only a safe failure code for missing resources or plugin exceptions', () => {
  assert.deepEqual(run({...job, resources:{}}), [{ok:false, code:'permission'}]);
  assert.deepEqual(run({...job, entry:"throw new Error('private diagnostic')"}), [{ok:false, code:'failed'}]);
  assert.deepEqual(run({...job, entry:`module.exports.createRuntime=({https})=>({
    query:()=>https({url:'https://sample.invalid',method:'GET'}),dispose(){}
  })`}), [{ok:false, code:'permission'}]);
});

test('Android bootstrap preserves the single-session busy result', () => {
  assert.deepEqual(run({...job, entry:`module.exports.createRuntime=({datasetError})=>({
    query(){ throw datasetError('busy') },dispose(){}
  })`}), [{ok:false, code:'busy'}]);
});
