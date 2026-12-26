import type { MobileEntryRange } from "@gim/contracts-native";
import type { SourceEntry } from "../../native/projectSource";
import { readLargeIfc, type IfcTextSegments } from "./ifcTextSegments";
import { ModelMemoryError, requireMemory } from "../modelMemory";

interface Waiting {
  entry: SourceEntry;
  promise: Promise<string>;
  resolve: (text: string) => void;
  reject: (error: unknown) => void;
}
const batchBytes = 4 * 1024 * 1024,
  smallText = 256 * 1024,
  maxRanges = 256;
const decode = (bytes: Uint8Array) => {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("gb18030", { fatal: true }).decode(bytes);
  }
};

/** Batches actual SDK reference hints, applying backpressure at the native bridge. */
export class SemanticSourceReader {
  private byPath: Map<string, SourceEntry>;
  private hot = new Map<string, string>();
  private pending = new Map<string, Waiting>();
  private ifcReads = new Map<string, Promise<IfcTextSegments>>();
  private queue: Waiting[] = [];
  private draining = false;
  private hotBytes = 0;
  readonly counts = { batches: 0, bytes: 0 };
  constructor(
    entries: readonly SourceEntry[],
    private transfer: (ranges: MobileEntryRange[]) => Promise<ArrayBuffer>,
    private signal?: AbortSignal,
    private memory: () => Promise<number | null> = () => Promise.resolve(null),
  ) {
    this.byPath = new Map(entries.map((entry) => [entry.path, entry]));
  }
  // Ordered callers resume at the returned cursor. Ordinary graph hints
  // remain opportunistic and are split by drain() as before.
  prefetch = (paths: readonly string[], start?: number) => {
    let i = start ?? 0;
    let remaining = start === undefined ? Infinity : batchBytes;
    for (; i < paths.length && this.pending.size < maxRanges; i++) {
      const path = paths[i];
      const entry = this.byPath.get(path);
      if (
        !entry ||
        entry.bytes > smallText ||
        this.pending.has(path) ||
        this.hot.has(path)
      )
        continue;
      if (entry.bytes > remaining) break;
      remaining -= entry.bytes;
      void this.read(path).catch(() => {});
    }
    return i;
  };
  trimCache() {
    this.hot.clear();
    this.hotBytes = 0;
  }
  read = (path: string): Promise<string> => {
    const value = this.hot.get(path);
    if (value !== undefined) return Promise.resolve(value);
    const already = this.pending.get(path);
    if (already) return already.promise;
    const entry = this.byPath.get(path);
    if (!entry) return Promise.reject(Error("缺少来源条目 " + path));
    let resolve!: Waiting["resolve"], reject!: Waiting["reject"];
    const promise = new Promise<string>((ok, fail) => {
      resolve = ok;
      reject = fail;
    });
    const request = { entry, promise, resolve, reject };
    this.pending.set(path, request);
    this.queue.push(request);
    if (!this.draining) {
      this.draining = true;
      Promise.resolve()
        .then(() => this.drain())
        .catch((error: unknown) => {
          for (const request of this.pending.values()) request.reject(error);
          this.pending.clear();
          this.queue.length = 0;
          this.draining = false;
        });
    }
    return promise;
  };
  private remember(path: string, value: string) {
    const bytes = value.length * 2;
    if (bytes > smallText * 2) return;
    while (this.hotBytes + bytes > 4 * batchBytes && this.hot.size) {
      const first = this.hot.keys().next().value!;
      this.hotBytes -= this.hot.get(first)!.length * 2;
      this.hot.delete(first);
    }
    this.hot.set(path, value);
    this.hotBytes += bytes;
  }
  private async block(ranges: MobileEntryRange[]) {
    if (this.signal?.aborted)
      throw new DOMException("工程已关闭", "AbortError");
    const raw = await this.transfer(ranges);
    if (this.signal?.aborted)
      throw new DOMException("工程已关闭", "AbortError");
    const size = ranges.reduce((n, r) => n + r.length, 0);
    if (raw.byteLength !== size) throw Error("来源批次长度不符");
    this.counts.batches++;
    this.counts.bytes += size;
    return new Uint8Array(raw);
  }
  readIfcSegments = (path: string) => {
    const entry = this.byPath.get(path);
    if (!entry || entry.bytes <= batchBytes) return undefined;
    const pending = this.ifcReads.get(path);
    if (pending) return pending;
    const reading = this.memory()
      .then((available) =>
        readLargeIfc(
          entry.bytes,
          (offset, length) =>
            this.block([{ entryId: entry.id, offset, length }]),
          batchBytes,
          this.signal,
          available,
        ),
      )
      .finally(() => this.ifcReads.delete(path));
    this.ifcReads.set(path, reading);
    return reading;
  };
  async readBinary(path: string): Promise<Uint8Array> {
    const entry = this.byPath.get(path);
    if (!entry) throw Error("缺少来源条目 " + path);
    if (entry.bytes <= batchBytes)
      return this.block([
        { entryId: entry.id, offset: 0, length: entry.bytes },
      ]);
    return this.large(entry);
  }
  private async large(entry: SourceEntry) {
    requireMemory(entry.bytes, await this.memory(), "来源缓冲区");
    let data: Uint8Array;
    try {
      data = new Uint8Array(entry.bytes);
    } catch (error) {
      if (error instanceof RangeError) throw new ModelMemoryError("来源缓冲区");
      throw error;
    }
    for (let offset = 0; offset < data.length; offset += batchBytes) {
      data.set(
        await this.block([
          {
            entryId: entry.id,
            offset,
            length: Math.min(batchBytes, data.length - offset),
          },
        ]),
        offset,
      );
    }
    return data;
  }
  private async readBatch(batch: Waiting[]) {
    if (batch[0].entry.bytes > batchBytes) {
      batch[0].resolve(decode(await this.large(batch[0].entry)));
      return;
    }
    const bytes = await this.block(
      batch.map(({ entry }) => ({
        entryId: entry.id,
        offset: 0,
        length: entry.bytes,
      })),
    );
    let start = 0;
    for (const request of batch) {
      const end = start + request.entry.bytes;
      try {
        const text = decode(bytes.subarray(start, end));
        this.remember(request.entry.path, text);
        request.resolve(text);
      } catch (error) {
        request.reject(error);
      }
      start = end;
    }
  }
  private async drain() {
    while (this.queue.length) {
      const batch = [this.queue.shift()!];
      let total = batch[0].entry.bytes;
      while (
        this.queue.length &&
        batch.length < maxRanges &&
        total + this.queue[0].entry.bytes <= batchBytes
      ) {
        const next = this.queue.shift()!;
        total += next.entry.bytes;
        batch.push(next);
      }
      try {
        await this.readBatch(batch);
      } catch (error) {
        // Let the outer handler reject all pending reads on cancellation.
        if (this.signal?.aborted || (error as Error)?.name === "AbortError")
          throw error;
        // A failed grouped read must not suppress healthy siblings.
        if (batch.length > 1) {
          for (const request of batch) {
            try {
              await this.readBatch([request]);
            } catch (single) {
              if (
                this.signal?.aborted ||
                (single as Error)?.name === "AbortError"
              )
                throw single;
              request.reject(single);
            }
          }
        } else batch[0].reject(error);
      }
      for (const { entry } of batch) this.pending.delete(entry.path);
    }
    this.draining = false;
  }
}
