import { expect, it } from 'vitest';
import { settlePreloads } from '../settlePreloads';

it('waits for later stylesheet loads and retains each outcome in link order', async () => {
  let finish!: () => void;
  const delayed = new Promise<void>(resolve => { finish = resolve; });
  const failure = new Error('stylesheet missing');
  let settled = false;
  const results = settlePreloads([delayed, Promise.reject(failure), undefined])
    .then(rows => { settled = true; return rows; });
  await Promise.resolve();
  expect(settled).toBe(false);
  finish();
  expect(await results).toEqual([
    { status: 'fulfilled', value: undefined },
    { status: 'rejected', reason: failure },
    { status: 'fulfilled', value: undefined },
  ]);
  expect(await settlePreloads([])).toEqual([]);
});
