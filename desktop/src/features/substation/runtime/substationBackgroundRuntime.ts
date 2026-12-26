import { reportBackgroundError } from '../../../utils/backgroundErrors.js';
import type { PerfSession } from '../../../utils/perfTimings.js';

export type SubstationBackgroundTaskName =
  'remainingIfc' | 'spatialSemanticCacheRestore' | 'stdSld' | 'cachePersistence' | 'devGeometry';
export type SubstationBackgroundGate = 'interactive' | 'coordinateAnchorReady' | 'allIfcReady';

export type SubstationBackgroundTaskState =
  'queued' | 'running' | 'completed' | 'cancelled' | 'failed';

export interface SubstationBackgroundTaskEvent {
  task: SubstationBackgroundTaskName;
  state: SubstationBackgroundTaskState;
  priority: number;
  heavy: boolean;
  queueWaitMs?: number;
  durationMs?: number;
  error?: string;
  sessionId: number;
}

export interface SubstationBackgroundTaskSpec {
  task: SubstationBackgroundTaskName;
  /** Lower values run first within the same scheduler lane. */
  priority: number;
  /** Heavy tasks never run together; each task retains its explicit readiness gate. */
  heavy: boolean;
  startAfter: SubstationBackgroundGate;
  /** Manually driven lifecycle marker, never selected by a drain. */
  manual?: boolean;
  run: () => Promise<void> | void;
}

interface TaskRecord {
  spec: SubstationBackgroundTaskSpec;
  state: SubstationBackgroundTaskState;
  queuedAt: number;
  startedAt?: number;
}

export interface SubstationBackgroundCoordinatorOptions {
  session: PerfSession;
  isCurrent: () => boolean;
  onEvent?: (event: SubstationBackgroundTaskEvent) => void;
  onFineEvent?: (event: {
    key: string;
    state: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
    atMs: number;
    queueWaitMs?: number;
    durationMs?: number;
  }) => void;
}

/** The IFC queue owns its manual marker. The light lane joins spatial/DEV
 * work; explicit detail requests take priority over deferred persistence. */
export class SubstationBackgroundCoordinator {
  private readonly tasks = new Map<SubstationBackgroundTaskName, TaskRecord>();
  private interactive = false;
  private coordinateAnchorReady = false;
  private allIfcReady = false;
  private lightRunning = false;
  private heavyRunning = false;
  private drainScheduled = false;
  private priorityWork = new Map<
    string,
    {
      run: () => Promise<void>;
      promise: Promise<void>;
      resolve: () => void;
      reject: (error: unknown) => void;
      queuedAt: number;
      state: 'queued' | 'running';
    }
  >();

  constructor(private readonly options: SubstationBackgroundCoordinatorOptions) {}

  enqueue(spec: SubstationBackgroundTaskSpec): boolean {
    const existing = this.tasks.get(spec.task);
    if (existing && (existing.state === 'queued' || existing.state === 'running')) return false;
    const record: TaskRecord = {
      spec,
      state: 'queued',
      queuedAt: performance.now(),
    };
    this.tasks.set(spec.task, record);
    this.emit(record);
    this.scheduleDrain();
    return true;
  }

  /** Register the sequential IFC tail before interactive is reached. */
  registerRemainingIfc(): void {
    this.enqueue({
      task: 'remainingIfc',
      priority: 0,
      heavy: false,
      startAfter: 'interactive',
      manual: true,
      run: () => undefined,
    });
  }

  startRemainingIfc(): void {
    this.startManual('remainingIfc');
  }

  completeRemainingIfc(): void {
    this.completeManual('remainingIfc');
  }

  markInteractive(): void {
    if (this.interactive) return;
    this.interactive = true;
    this.scheduleDrain();
  }

  markAllIfcReady(): void {
    if (this.allIfcReady) return;
    this.allIfcReady = true;
    this.scheduleDrain();
  }

  markCoordinateAnchorReady(): void {
    if (this.coordinateAnchorReady) return;
    this.coordinateAnchorReady = true;
    this.scheduleDrain();
  }

  enqueueUserIfcFine(
    key: string,
    run: () => Promise<void>,
  ): { promise: Promise<void>; cancel: () => boolean } {
    const existing = this.priorityWork.get(key);
    if (existing) return { promise: existing.promise, cancel: () => this.cancelUserIfcFine(key) };
    let resolve!: () => void, reject!: (error: unknown) => void;
    const promise = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    this.priorityWork.set(key, {
      run,
      promise,
      resolve,
      reject,
      queuedAt: performance.now(),
      state: 'queued',
    });
    this.options.onFineEvent?.({ key, state: 'queued', atMs: performance.now() });
    this.scheduleDrain();
    return { promise, cancel: () => this.cancelUserIfcFine(key) };
  }

  cancelUserIfcFine(key: string): boolean {
    const task = this.priorityWork.get(key);
    if (!task || task.state !== 'queued') return false;
    this.priorityWork.delete(key);
    const error = new Error('精细几何请求已取消排队');
    error.name = 'AbortError';
    task.reject(error);
    this.options.onFineEvent?.({
      key,
      state: 'cancelled',
      atMs: performance.now(),
      queueWaitMs: performance.now() - task.queuedAt,
    });
    this.scheduleDrain();
    return true;
  }

  private nextUserFine() {
    // Map iteration preserves enqueue order, including across cancellations.
    for (const entry of this.priorityWork) if (entry[1].state === 'queued') return entry;
  }

  private async runUserFine(
    key: string,
    task: NonNullable<ReturnType<SubstationBackgroundCoordinator['nextUserFine']>>[1],
  ): Promise<void> {
    task.state = 'running';
    const started = performance.now();
    try {
      this.options.onFineEvent?.({
        key,
        state: 'running',
        atMs: started,
        queueWaitMs: started - task.queuedAt,
      });
      await task.run();
      task.resolve();
      this.options.onFineEvent?.({
        key,
        state: this.options.isCurrent() ? 'completed' : 'cancelled',
        atMs: performance.now(),
        durationMs: performance.now() - started,
      });
    } catch (error) {
      task.reject(error);
      this.options.onFineEvent?.({
        key,
        state: this.options.isCurrent() ? 'failed' : 'cancelled',
        atMs: performance.now(),
        durationMs: performance.now() - started,
      });
    } finally {
      this.priorityWork.delete(key);
      if (!this.options.isCurrent()) this.cancelPending();
    }
  }

  /** Mark all not-yet-started tasks cancelled when a session becomes stale. */
  cancelPending(): void {
    for (const record of this.tasks.values()) {
      if (record.state !== 'queued') continue;
      record.state = 'cancelled';
      this.emit(record);
    }
    this.cancelPendingUserIfcFine();
  }

  cancelPendingUserIfcFine(): void {
    for (const [key, task] of this.priorityWork)
      if (task.state === 'queued') this.cancelUserIfcFine(key);
  }

  isPreparingDevGeometry(): boolean {
    const state = this.tasks.get('devGeometry')?.state;
    return state === 'queued' || state === 'running';
  }

  snapshot(): Array<SubstationBackgroundTaskEvent & { queuedMs?: number }> {
    const now = performance.now();
    return Array.from(this.tasks.values()).map((record) => ({
      task: record.spec.task,
      state: record.state,
      priority: record.spec.priority,
      heavy: record.spec.heavy,
      ...(record.state === 'queued' ? { queuedMs: Math.max(0, now - record.queuedAt) } : {}),
      sessionId: this.options.session.id,
    }));
  }

  private startManual(task: SubstationBackgroundTaskName): void {
    const record = this.tasks.get(task);
    if (!record || record.state !== 'queued') return;
    if (!this.options.isCurrent()) {
      record.state = 'cancelled';
      this.emit(record);
      return;
    }
    record.state = 'running';
    record.startedAt = performance.now();
    this.emit(record);
  }

  private completeManual(task: SubstationBackgroundTaskName): void {
    const record = this.tasks.get(task);
    // The tail can finish without any usable model ever starting the marker.
    if (!record || (record.state !== 'running' && record.state !== 'queued')) return;
    record.state = this.options.isCurrent() ? 'completed' : 'cancelled';
    this.emit(record);
  }

  private scheduleDrain(): void {
    if (this.drainScheduled) return;
    this.drainScheduled = true;
    queueMicrotask(() => {
      this.drainScheduled = false;
      this.drainLight();
      this.drainHeavy();
    });
  }

  private drainLight(): void {
    if (!this.interactive || this.lightRunning) return;
    if (!this.options.isCurrent()) {
      this.cancelPending();
      return;
    }
    const candidates = Array.from(this.tasks.values())
      .filter(
        (record) =>
          record.state === 'queued' &&
          !record.spec.heavy &&
          !record.spec.manual &&
          (record.spec.startAfter === 'interactive' ||
            record.spec.startAfter === 'coordinateAnchorReady') &&
          this.gateReady(record.spec.startAfter),
      )
      .sort((a, b) => a.spec.priority - b.spec.priority || a.queuedAt - b.queuedAt);
    const next = candidates[0];
    if (!next) return;
    this.lightRunning = true;
    void Promise.resolve(
      this.run(next).finally(() => {
        this.lightRunning = false;
        this.scheduleDrain();
      }),
    ).catch(reportBackgroundError);
  }

  private drainHeavy(): void {
    if (this.heavyRunning || !this.options.isCurrent()) return;
    if (this.interactive && this.priorityWork.size) {
      const next = this.nextUserFine();
      if (next) {
        this.heavyRunning = true;
        void Promise.resolve(
          this.runUserFine(next[0], next[1]).finally(() => {
            this.heavyRunning = false;
            this.scheduleDrain();
          }),
        ).catch(reportBackgroundError);
        return;
      }
    }
    const candidates = Array.from(this.tasks.values())
      .filter(
        (record) =>
          record.state === 'queued' && record.spec.heavy && this.gateReady(record.spec.startAfter),
      )
      .sort((a, b) => a.spec.priority - b.spec.priority || a.queuedAt - b.queuedAt);
    const next = candidates[0];
    if (next) {
      this.heavyRunning = true;
      void Promise.resolve(
        this.run(next).finally(() => {
          this.heavyRunning = false;
          this.scheduleDrain();
        }),
      ).catch(reportBackgroundError);
      return;
    }
    this.drainLowPriority();
  }

  private drainLowPriority(): void {
    if (!this.allIfcReady || this.heavyRunning || this.lightRunning || !this.options.isCurrent())
      return;
    const candidates = Array.from(this.tasks.values())
      .filter(
        (record) =>
          record.state === 'queued' &&
          !record.spec.manual &&
          !record.spec.heavy &&
          this.gateReady(record.spec.startAfter),
      )
      .sort((a, b) => a.spec.priority - b.spec.priority || a.queuedAt - b.queuedAt);
    const next = candidates[0];
    if (!next) return;
    this.lightRunning = true;
    void Promise.resolve(
      this.run(next).finally(() => {
        this.lightRunning = false;
        this.scheduleDrain();
      }),
    ).catch(reportBackgroundError);
  }

  private gateReady(gate: SubstationBackgroundGate): boolean {
    if (gate === 'interactive') return this.interactive;
    if (gate === 'coordinateAnchorReady')
      return (this.interactive || this.allIfcReady) && this.coordinateAnchorReady;
    return this.allIfcReady;
  }

  private async run(record: TaskRecord): Promise<void> {
    if (record.state !== 'queued') return;
    if (!this.options.isCurrent()) {
      record.state = 'cancelled';
      this.emit(record);
      return;
    }
    record.state = 'running';
    record.startedAt = performance.now();
    this.emit(record);
    try {
      await record.spec.run();
      record.state = this.options.isCurrent() ? 'completed' : 'cancelled';
      this.emit(record);
    } catch (error) {
      record.state = this.options.isCurrent() ? 'failed' : 'cancelled';
      this.emit(record, error);
    }
  }

  private emit(record: TaskRecord, error?: unknown): void {
    const now = performance.now();
    this.options.onEvent?.({
      task: record.spec.task,
      state: record.state,
      priority: record.spec.priority,
      heavy: record.spec.heavy,
      ...(record.startedAt != null
        ? { queueWaitMs: Math.max(0, record.startedAt - record.queuedAt) }
        : {}),
      ...(record.startedAt != null && record.state !== 'queued'
        ? { durationMs: Math.max(0, now - record.startedAt) }
        : {}),
      ...(error !== undefined
        ? {
            error:
              error instanceof Error
                ? error.message
                : typeof error === 'string'
                  ? error
                  : JSON.stringify(error),
          }
        : {}),
      sessionId: this.options.session.id,
    });
  }
}
