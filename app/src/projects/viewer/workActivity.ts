/** After the active source job, a hidden workspace waits for the foreground. */
export class WorkActivity {
  private blocked?: Promise<void>;
  private release?: () => void;
  private tail = Promise.resolve();
  private listeners = new Set<(paused: boolean) => void>();
  setPaused(paused: boolean) {
    if (paused === Boolean(this.blocked)) return;
    if (paused) {
      this.blocked = new Promise((resolve) => {
        this.release = resolve;
      });
    } else {
      this.blocked = undefined;
      this.release?.();
      this.release = undefined;
    }
    for (const listener of this.listeners) listener(paused);
  }
  wait() {
    return this.blocked;
  }
  /** Serialize geometry publication and refinement. Base source Workers can keep compiling. */
  run<T>(job: () => Promise<T>): Promise<T> {
    const next = this.tail.then(async () => {
      await this.wait();
      return job();
    });
    this.tail = next.then(
      () => {},
      () => {},
    );
    return next;
  }
  foregroundTimeout(ms: number, expire: () => void) {
    let remaining = ms,
      start = 0,
      timer: ReturnType<typeof setTimeout> | undefined;
    const changed = (paused: boolean) => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
        remaining -= performance.now() - start;
      }
      if (!paused) {
        start = performance.now();
        timer = setTimeout(expire, Math.max(0, remaining));
      }
    };
    this.listeners.add(changed);
    changed(Boolean(this.blocked));
    return () => {
      clearTimeout(timer);
      this.listeners.delete(changed);
    };
  }
}
