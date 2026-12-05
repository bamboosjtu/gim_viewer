import { expect, it, vi } from 'vitest';
import { WorkerRequests } from '../workerRequests.js';

it('rejects a duplicate without sending it or replacing the live request', async () => {
  const requests = new WorkerRequests<number>();
  const first = requests.request(1, () => {});
  const duplicate = vi.fn();
  await expect(requests.request(1, duplicate)).rejects.toThrow('Duplicate worker request');
  expect(duplicate).not.toHaveBeenCalled();
  requests.settle(1, 7);
  await expect(first).resolves.toBe(7);
});

it('settles timeouts, send failures and late replies exactly once', async () => {
  vi.useFakeTimers();
  try {
    const stop = vi.fn();
    const requests = new WorkerRequests<number>(100, stop);
    const timeout = expect(requests.request(1, () => {})).rejects.toThrow('超时');
    const sibling = requests.request(3, () => {}, 500);
    await vi.advanceTimersByTimeAsync(100);
    requests.settle(3, 7);
    await expect(sibling).resolves.toBe(7);
    await timeout;
    expect(stop).toHaveBeenCalledOnce();
    requests.settle(1, 42);
    await expect(
      requests.request(2, () => {
        throw Error('send');
      }),
    ).rejects.toThrow('send');
    expect(requests.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
