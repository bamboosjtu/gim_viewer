import { batchEnvelope, packDevArtifact } from './devArtifactFixture.js';
import { expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('../runtime.js', () => ({ isTauri: () => true }));
vi.mock('../../src/infrastructure/native/invokeTimed.js', () => ({ invokeTimed: mocks.invoke }));
import { readDevArtifactResult } from '../devLodCache.js';
function envelope(paths: string[], corrupt = false): ArrayBuffer {
  const chunks = paths.map((entry) => ({
    path: entry,
    bytes: packDevArtifact(
      corrupt && entry.endsWith('broken') ? 'wrong' : entry.slice(entry.indexOf('/') + 1),
      { value: entry },
    ),
  }));
  return batchEnvelope(chunks);
}
it('coalesces native reads in bounded batches, retaining identities and isolating a corrupt row', async () => {
  mocks.invoke.mockImplementation(async (_command: string, args: { entryPaths: string[] }) =>
    envelope(args.entryPaths, true),
  );
  const context = { projectId: 1, sourceSha256: 'a'.repeat(64) };
  const keys = Array.from({ length: 20 }, (_, i) => (i === 19 ? 'broken' : `key-${i}`));
  const results = await Promise.all(
    keys.map((key) => readDevArtifactResult<{ value: string }>('catalog', key, context)),
  );
  expect(mocks.invoke).toHaveBeenCalledTimes(1);
  expect(mocks.invoke.mock.calls.map((call) => call[1].entryPaths.length)).toEqual([20]);
  expect(results[0]).toEqual({ status: 'hit', value: { value: 'catalog/key-0' } });
  expect(results[19].status).toBe('invalid');
  expect(mocks.invoke.mock.calls[0][1].sourceGimSha256).toBe(context.sourceSha256);
});

it('keeps larger coalesced requests within the native 64-entry ceiling without losing identities', async () => {
  mocks.invoke.mockReset();
  mocks.invoke.mockImplementation(async (_command: string, args: { entryPaths: string[] }) =>
    envelope(args.entryPaths),
  );
  const context = { projectId: 1, sourceSha256: 'a'.repeat(64) };
  const keys = Array.from({ length: 70 }, (_, i) => `boundary-${i}`);
  const results = await Promise.all(
    keys.map((key) => readDevArtifactResult<{ value: string }>('catalog', key, context)),
  );
  expect(mocks.invoke.mock.calls.map((call) => call[1].entryPaths.length)).toEqual([64, 6]);
  expect(results.map((row) => row.value?.value)).toEqual(keys.map((key) => `catalog/${key}`));
});
