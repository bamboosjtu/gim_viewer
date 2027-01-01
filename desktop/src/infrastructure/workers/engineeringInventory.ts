import type { EngineeringEvidenceCheckpoint as Checkpoint } from './engineeringWorkerProtocol.js';

type Inventory = Checkpoint['snapshot'];
export type InventoryChunk = {
  type: 'inventory-chunk';
  offset: number;
  paths: readonly string[];
  entries: Inventory['entries'];
  coverage: Inventory['coverage'];
};
export type InventorySize = { paths: number; entries: number; coverage: number };
const PAGE = 512;
export function sendInventory(checkpoint: Checkpoint, post: (chunk: InventoryChunk) => void) {
  const {
    identity: { entries: paths },
    snapshot: { entries, coverage },
  } = checkpoint;
  const total = Math.max(entries.length, coverage.length, paths.length);
  if (total <= PAGE) return;
  for (let offset = 0; offset < total; offset += PAGE)
    post({
      type: 'inventory-chunk',
      offset,
      paths: paths.slice(offset, offset + PAGE),
      entries: entries.slice(offset, offset + PAGE),
      coverage: coverage.slice(offset, offset + PAGE),
    });
  checkpoint.identity = { ...checkpoint.identity, entries: [] };
  checkpoint.snapshot = { ...checkpoint.snapshot, entries: [], coverage: [] };
  return { paths: paths.length, entries: entries.length, coverage: coverage.length };
}

/** Per RPC staging. Only the final reply may make these maps observable. */
export class PendingInventory {
  private paths: string[] = [];
  private entries: Inventory['entries'][number][] = [];
  private coverage: Inventory['coverage'][number][] = [];
  readonly byId = new Map<string, Inventory['entries'][number]>();
  readonly byEntry = new Map<string, Inventory['coverage'][number]>();
  private offset = 0;
  append(chunk: InventoryChunk) {
    const { paths, entries, coverage } = chunk;
    if (
      chunk.offset !== this.offset ||
      Math.max(paths.length, entries.length, coverage.length) > PAGE
    )
      throw Error('Invalid evidence page order');
    this.paths.push(...paths);
    this.entries.push(...entries);
    this.coverage.push(...coverage);
    for (const e of entries) this.byId.set(e.id, e);
    for (const e of coverage) this.byEntry.set(e.entryId, e);
    this.offset += PAGE;
  }
  finish(checkpoint: Checkpoint, size: InventorySize) {
    if (
      size.paths !== this.paths.length ||
      size.entries !== this.entries.length ||
      size.coverage !== this.coverage.length
    )
      throw Error('Incomplete evidence pages');
    checkpoint.identity = { ...checkpoint.identity, entries: this.paths };
    checkpoint.snapshot = {
      ...checkpoint.snapshot,
      entries: this.entries,
      coverage: this.coverage,
    };
  }
}
