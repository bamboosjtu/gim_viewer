// @vitest-environment node
import { expect, it } from 'vitest';
import { sendInventory, PendingInventory, type InventoryChunk } from '../engineeringInventory.js';
import type { EngineeringEvidenceCheckpoint } from '../engineeringWorkerProtocol.js';

function createCheckpoint(): EngineeringEvidenceCheckpoint {
  const paths = Array.from({ length: 1888 }, (_, i) => 'f' + i);
  return {
    bytes: new Uint8Array(),
    sourceRevision: 1,
    buildSequence: 1,
    identity: { entries: paths, sourceSha256: 's', parserVersion: 'v1' },
    snapshot: {
      scope: 's',
      revision: 1,
      sourceRevision: 1,
      inventoryComplete: true,
      entries: paths.map((id) => ({
        id,
        path: id,
        readStatus: 'available',
        status: 'complete',
        formatHint: 'cbm',
      })),
      coverage: paths
        .slice(1)
        .map((entryId) => ({ entryId, restorable: true, status: 'complete' })),
    },
  };
}
it('builds the two evidence lookup tables while receiving bounded pages', () => {
  const checkpoint = createCheckpoint(),
    before = structuredClone(checkpoint),
    pending = new PendingInventory();
  const size = sendInventory(checkpoint, (p) => pending.append(structuredClone(p)))!;
  expect(checkpoint.snapshot.entries.length).toBe(0);
  expect(checkpoint.identity.entries.length).toBe(0);
  pending.finish(checkpoint, size);
  expect(checkpoint).toEqual(before);
  expect(pending.byId.get('f591')).toBe(checkpoint.snapshot.entries[591]);
  expect(pending.byEntry.get('f591')).toBe(checkpoint.snapshot.coverage[590]);
});
it('rejects dropped, duplicated and out-of-order evidence chunks', () => {
  const checkpoint = createCheckpoint(),
    pending = new PendingInventory(),
    pages: InventoryChunk[] = [];
  const size = sendInventory(checkpoint, (p) => pages.push(p))!;
  expect(() => pending.append(pages[1])).toThrow();
  pending.append(pages[0]);
  expect(() => pending.append(pages[0])).toThrow();
  expect(() => pending.finish(checkpoint, size)).toThrow();
});
