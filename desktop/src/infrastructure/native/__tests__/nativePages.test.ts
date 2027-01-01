// @vitest-environment node
import { expect, it } from 'vitest';
import { NativePages } from '../nativePages.js';

function page(at: number, data: number[]) {
  const block = new Uint8Array(8 + data.length);
  const view = new DataView(block.buffer);
  view.setUint32(0, 6, true);
  view.setUint32(4, at, true);
  block.set(data, 8);
  return block.buffer;
}
const reply = new Uint8Array([71, 87, 83, 49, 6, 0, 0, 0]).buffer;
it('waits for the last ordered response and preserves original bytes', async () => {
  const queue = new NativePages();
  queue.accept(page(0, [1, 2, 3]));
  const pending = queue.finish(reply);
  queue.accept(page(3, [4, 5, 6]));
  expect([...new Uint8Array(await pending)]).toEqual([1, 2, 3, 4, 5, 6]);
  const direct = page(0, [1]);
  expect(await new NativePages().finish(direct)).toBe(direct);
});
it('rejects gaps, duplicate offsets, inconsistent owners and oversized replies', async () => {
  for (const bad of [page(0, [2]), page(3, [3]), page(1, [1, 2, 3, 4, 5, 6]), new ArrayBuffer(0)]) {
    const queue = new NativePages();
    queue.accept(page(0, [1]));
    queue.accept(bad);
    await expect(queue.finish(reply)).rejects.toThrow();
  }
  const stale = new NativePages(() => false);
  stale.accept(page(0, [1]));
  await expect(stale.finish(reply)).rejects.toMatchObject({ name: 'StaleSessionError' });
});
