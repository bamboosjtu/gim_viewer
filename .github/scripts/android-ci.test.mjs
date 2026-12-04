import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const workflow = readFileSync(new URL('../workflows/android-ci.yml', import.meta.url), 'utf8');

test('uses the manual SHA only during source selection and labels the artifact with the resolved commit', () => {
  const steps = workflow.split(/^      - name: /m).slice(1);
  const checkout = steps.findIndex(step => step.includes('uses: actions/checkout@'));
  const selection = steps.findIndex(step => step.includes('SOURCE_SHA: ${{ inputs.source_sha }}'));
  const guard = steps.findIndex(step => step.includes('git ls-files'));
  assert.ok(checkout >= 0 && checkout < selection && selection < guard);
  assert.deepEqual(steps.filter(step => step.includes('inputs.source_sha')), [steps[selection]]);
  assert.match(steps[selection], /if: github\.event_name == 'workflow_dispatch'/);
  assert.ok(workflow.includes('name: gim-viewer-android-${{ steps.source.outputs.sha }}'));
});

test('isolates every manual signing run and still coalesces branch CI by event and ref', () => {
  const concurrency = workflow.match(/^concurrency:\r?\n((?:[ \t]+[^\r\n]*\r?\n)+)/m)?.[1] ?? '';
  assert.equal(
    concurrency.match(/^\s*group: (.+)$/m)?.[1],
    'android-ci-${{ github.workflow }}-${{ github.event_name }}-' +
      "${{ github.event_name == 'workflow_dispatch' && github.run_id || github.ref }}",
  );
  assert.equal(
    concurrency.match(/^\s*cancel-in-progress: (.+)$/m)?.[1],
    "${{ github.event_name != 'workflow_dispatch' }}",
  );
});
