/** One ordered IFC queue owns at most one idle JS worker. The conversion
 * gate still owns active work and each task creates and disposes its own API. */
export class IfcConversionWorkerSlot {
  private idle?: Worker;
  private closed = false;

  take(): Worker | undefined {
    const worker = this.idle;
    this.idle = undefined;
    return worker;
  }

  keep(worker: Worker): void {
    if (this.closed || this.idle) {
      worker.terminate();
      return;
    }
    this.idle = worker;
    const discard = () => {
      if (this.idle === worker) this.take()?.terminate();
    };
    worker.onerror = discard;
    worker.onmessageerror = discard;
  }

  dispose = (): void => {
    this.closed = true;
    this.take()?.terminate();
  };
}
