export class IfcSourceTask {
  private readonly controller = new AbortController();
  reason?: string;
  constructor(readonly path: string) {}
  get signal() {
    return this.controller.signal;
  }
  stop(reason: string) {
    if (this.signal.aborted) return;
    this.reason = reason;
    this.controller.abort();
  }
  check() {
    if (this.signal.aborted) throw new DOMException(this.reason, "AbortError");
  }
  /** Release the scheduler even when a platform read cannot be interrupted mid-call. */
  wait<T>(work: Promise<T>) {
    return new Promise<T>((resolve, reject) => {
      const cancelled = () =>
        reject(new DOMException(this.reason, "AbortError"));
      this.signal.addEventListener("abort", cancelled, { once: true });
      if (this.signal.aborted) cancelled();
      work
        .then(resolve, reject)
        .finally(() => this.signal.removeEventListener("abort", cancelled));
    });
  }
}
