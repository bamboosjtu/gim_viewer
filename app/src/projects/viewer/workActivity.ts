/** After the active source job, a hidden workspace waits for the foreground. */
export class WorkActivity {
  private blocked?: Promise<void>;
  private release?: () => void;
  setPaused(paused: boolean) {
    if (paused && !this.blocked) {
      this.blocked = new Promise((resolve) => {
        this.release = resolve;
      });
    } else if (!paused && this.blocked) {
      this.blocked = undefined;
      this.release?.();
      this.release = undefined;
    }
  }
  wait() {
    return this.blocked;
  }
}
