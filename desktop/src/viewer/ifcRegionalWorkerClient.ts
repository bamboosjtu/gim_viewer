import { stationColorMode } from '@gim/gim-primitives/geometry/stationPalette.js';
import { createMeasuredWorker, measurementWorkerUrl } from '../measurement/hostWorker.js';
import { WorkerRequests } from '../runtime/workerRequests.js';
import type { RegionalIndex } from './ifcRegionalData.js';
import type { RegionalCommand, RegionalMessage, WorkerReplies } from './ifcRegionalProtocol.js';
import measuredWorkerAsset from './ifcRegionalWorker.ts?worker&url';

/** Source-transport counters owned by one regional worker; render counters stay on the runtime. */
export interface IfcRegionalWorkerDiagnostics {
  stage: string;
  sourceChecks: number;
  sourceOpenCount: number;
  sourceOpenWallMs: number;
  sourceReads: number;
  sourceBytes: number;
  subsetBuilds: number;
  subsetBuildWallMs: number;
  subsetIndexWallMs: number;
  subsetRecords: number;
  subsetFallbacks: number;
  subsetFallbackReason: string;
  error: string;
}

/** Explicit runtime port. The transport never reaches into runtime fields directly. */
export interface IfcRegionalWorkerHost {
  readonly diagnostics: IfcRegionalWorkerDiagnostics;
  readonly index: RegionalIndex;
  readonly sourcePath: string;
  wasm(): { path: string; absolute: boolean };
  readSourceBytes(): Promise<Uint8Array | null>;
  isCurrent(): boolean;
}

// A source model can consume hundreds of MB. Serialize regional source work
// across IFCs. Keep one source resident for nearby requests, with idle eviction.
let residentClient: IfcRegionalWorkerClient | null = null;
let regionalQueue = Promise.resolve();
export async function acquireRegionalSource(): Promise<() => void> {
  const previous = regionalQueue;
  let release!: () => void;
  regionalQueue = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  return release;
}

/** Owns the regional worker, its request table and the resident-source lifetime. */
export class IfcRegionalWorkerClient {
  private worker: Worker | null = null;
  private opening: Promise<void> | null = null;
  private sequence = 0;
  private sourceGeneration = 0;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private retrySourceAt = 0;
  private pending = new WorkerRequests<unknown>(120_000, (error) => {
    this.fail(error);
  });
  constructor(private readonly host: IfcRegionalWorkerHost) {}
  /** Whether a live worker can accept a request. */
  get isOpen(): boolean {
    return this.worker !== null;
  }
  get hasPending(): boolean {
    return this.pending.size > 0;
  }
  /** Timestamp before which source work is skipped after a failure. */
  get retryAt(): number {
    return this.retrySourceAt;
  }
  /** Drop the idle-eviction deadline before an explicit source request. */
  clearIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
  }
  send<T extends RegionalCommand>(
    message: T,
    transfer: Transferable[] = [],
  ): Promise<WorkerReplies[T['type']]> {
    const worker = this.worker;
    if (!worker) return Promise.reject(Error('Regional worker unavailable'));
    const id = ++this.sequence;
    return this.pending.request(id, () =>
      worker.postMessage({ ...message, id }, transfer),
    ) as Promise<WorkerReplies[T['type']]>;
  }
  async open(): Promise<void> {
    this.clearIdle();
    if (this.opening) return this.opening;
    IfcRegionalWorkerClient.useSource(this);
    const generation = this.sourceGeneration;
    this.opening = (async () => {
      const bytes = await this.host.readSourceBytes();
      if (!this.host.isCurrent() || generation !== this.sourceGeneration || !bytes?.byteLength)
        throw Error('Regional source unavailable');
      this.host.diagnostics.sourceReads++;
      this.host.diagnostics.sourceBytes += bytes.byteLength;
      this.worker = createMeasuredWorker(
        'ifc-regional',
        (identity) =>
          new Worker(measurementWorkerUrl(measuredWorkerAsset, identity), {
            type: 'module',
            ...(identity ? { name: identity } : {}),
          }),
        this.host.sourcePath,
      );
      const opened = this.worker;
      this.worker.onmessage = ({ data }: MessageEvent<RegionalMessage>) => {
        if (this.worker !== opened) return;
        if ('stage' in data) {
          this.recordStage(data);
          return;
        }
        const error = data.error ? Error(data.error) : undefined;
        this.pending.settle(data.id, data.data, error);
        if (data.sourceUnavailable && error) this.fail(error);
      };
      this.worker.onerror = (e) => {
        if (this.worker !== opened) return;
        const error = Error(e.message || `Regional worker failed at ${e.filename}:${e.lineno}`);
        this.fail(error);
      };
      this.worker.onmessageerror = () => {
        if (this.worker === opened) this.fail(Error('Could not decode IFC worker reply'));
      };
      const owned =
        bytes.buffer instanceof ArrayBuffer &&
        bytes.byteOffset === 0 &&
        bytes.byteLength === bytes.buffer.byteLength
          ? new Uint8Array(bytes.buffer)
          : new Uint8Array(bytes);
      await this.send(
        {
          type: 'open',
          colorMode: stationColorMode(),
          bytes: owned,
          index: this.host.index,
          wasm: { ...this.host.wasm() },
        },
        [owned.buffer],
      );
      this.retrySourceAt = 0;
    })().catch((error: unknown) => {
      if (this.sourceGeneration === generation)
        this.fail(error instanceof Error ? error : Error(String(error)));
      throw error;
    });
    return this.opening;
  }
  /** Keep the source resident for nearby requests, with idle eviction. */
  retain(): void {
    this.clearIdle();
    if (this.host.isCurrent() && this.worker)
      this.idleTimer = setTimeout(() => {
        if (!this.pending.size) this.close();
      }, 30_000);
  }
  close(error = Error('Regional source released')): void {
    this.sourceGeneration++;
    this.clearIdle();
    this.idleTimer = null;
    if (residentClient === this) residentClient = null;
    this.pending.rejectAll(error);
    if (this.worker) {
      this.worker.onmessage = this.worker.onerror = this.worker.onmessageerror = null;
      this.worker.terminate();
    }
    this.worker = null;
    this.opening = null;
  }
  private static useSource(source: IfcRegionalWorkerClient): void {
    if (residentClient === source) return;
    residentClient?.close();
    residentClient = source;
  }
  private fail(error: Error): void {
    this.host.diagnostics.error = error.message;
    this.retrySourceAt = performance.now() + 5000;
    this.close(error);
  }
  private recordStage(data: Extract<RegionalMessage, { stage: string }>): void {
    this.host.diagnostics.stage = data.stage;
    if (data.stage === 'source-check') this.host.diagnostics.sourceChecks++;
    if (data.stage === 'source-open' || data.stage === 'source-reopen')
      this.host.diagnostics.sourceOpenCount++;
    if (data.stage === 'source-open-complete')
      this.host.diagnostics.sourceOpenWallMs += Number(data.elapsedMs) || 0;
    if (data.stage === 'subset-index')
      this.host.diagnostics.subsetIndexWallMs += Number(data.elapsedMs) || 0;
    if (data.stage === 'subset-built') {
      this.host.diagnostics.subsetBuilds++;
      this.host.diagnostics.subsetBuildWallMs += Number(data.elapsedMs) || 0;
      this.host.diagnostics.subsetRecords = Number(data.records) || 0;
    }
    if (data.stage === 'subset-fallback') {
      this.host.diagnostics.subsetFallbacks++;
      this.host.diagnostics.subsetFallbackReason = String(data.reason);
    }
  }
}
