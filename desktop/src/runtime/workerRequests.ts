import { GimError } from '@gim/contracts-native/errors.js';
/** One settlement path for worker requests, regardless of transport/protocol. */
export class WorkerRequests<T> {
  get size(): number {
    return this.pending.size;
  }
  private pending = new Map<
    number,
    {
      resolve(value: T): void;
      reject(error: Error): void;
      timer?: ReturnType<typeof setTimeout>;
      timeoutMs: number;
    }
  >();
  constructor(
    private timeoutMs = 120_000,
    private onTimeout: (error: Error) => void = () => {},
    private readonly serial = false,
  ) {}
  private expire(id: number): void {
    if (!this.pending.has(id)) return;
    const error = new GimError(
      'WORKER_TIMEOUT',
      `Worker 请求超时（${this.pending.get(id)!.timeoutMs} ms），请重试`,
    );
    this.settle(id, undefined, error);
    this.onTimeout(error);
  }
  request(id: number, send: () => void, timeoutMs = this.timeoutMs): Promise<T> {
    if (this.pending.has(id)) return Promise.reject(Error(`Duplicate worker request ${id}`));
    return new Promise((resolve, reject) => {
      const timer =
        this.serial && this.pending.size ? undefined : setTimeout(() => this.expire(id), timeoutMs);
      this.pending.set(id, { resolve, reject, timer, timeoutMs });
      try {
        send();
      } catch (error) {
        this.settle(id, undefined, error instanceof Error ? error : new Error(String(error)));
      }
    });
  }
  has(id: number): boolean {
    return this.pending.has(id);
  }
  /** Extend a live request only when its Worker reports actual stage progress. */
  touch(id: number): boolean {
    const row = this.pending.get(id);
    if (!row) return false;
    clearTimeout(row.timer);
    row.timer = setTimeout(() => this.expire(id), row.timeoutMs);
    return true;
  }
  settle(id: number, value?: T, error?: Error): void {
    const row = this.pending.get(id);
    if (!row) return;
    this.pending.delete(id);
    if (this.serial && row.timer !== undefined) {
      const next = this.pending.keys().next();
      if (!next.done) this.touch(next.value);
    }
    clearTimeout(row.timer);
    if (error) row.reject(error);
    else row.resolve(value as T);
  }
  rejectAll(error: Error): void {
    for (const id of [...this.pending.keys()]) this.settle(id, undefined, error);
  }
}
