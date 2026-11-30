import assert from 'node:assert/strict';
import test from 'node:test';
import { regressions } from './check-function-size.mjs';
const source = (name, count) => 'class ' + name + ' { execute() {\n' + 'if (busy) tick();\n'.repeat(count) + '} }';
test('blocks new debt and growth per owner, while allowing existing debt to shrink', () => {
  const before = source('A', 15);
  const check = (after) => regressions('a.ts', before, after).length;
  assert.equal(check(source('A', 14)), 0);
  assert.equal(check(source('A', 16)), 1);
  assert.equal(check(before + source('B', 13)), 1);
  assert.equal(check(before.replaceAll('tick()', 'update()')), 0);
  assert.equal(check(before + '\nfunction tooLong() {\n' + 'tick();\n'.repeat(80) + '}'), 1);
});
