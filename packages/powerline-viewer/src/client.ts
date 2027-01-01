import type { CompiledGeometrySource } from "@gim/gim-sdk/geometry";
import { compile, type Job } from "./compiler.js";
type Pending = {
  resolve: (value: CompiledGeometrySource) => void;
  reject: (error: Error) => void;
};
export class LineCompiler {
  private worker?: Worker;
  private failed = false;
  private closed = false;
  private seq = 0;
  private pending = new Map<number, Pending>();
  private stop(message: string) {
    this.worker?.terminate();
    this.worker = undefined;
    for (const p of this.pending.values()) p.reject(Error(message));
    this.pending.clear();
  }
  dispose() {
    this.closed = true;
    this.stop("线路已关闭");
  }
  private create() {
    const worker = new Worker(
      new URL("./compiler.worker.ts", import.meta.url),
      { type: "module" },
    );
    worker.onmessage = ({
      data,
    }: MessageEvent<{
      id: number;
      source?: CompiledGeometrySource;
      error?: string;
    }>) => {
      const p = this.pending.get(data.id);
      if (!p) return;
      this.pending.delete(data.id);
      if (data.source) p.resolve(data.source);
      else p.reject(Error(data.error));
    };
    worker.onerror = worker.onmessageerror = () => {
      this.failed = true;
      this.stop("线路几何 Worker 不可用");
    };
    return worker;
  }
  async run(job: Job) {
    if (this.closed) throw Error("线路已关闭");
    if (
      !this.failed &&
      typeof Worker !== "undefined" &&
      job.data.length >= 16384
    ) {
      try {
        this.worker ??= this.create();
      } catch {
        this.failed = true;
      }
      const worker = this.worker;
      if (worker)
        return new Promise<CompiledGeometrySource>((resolve, reject) => {
          const id = ++this.seq;
          this.pending.set(id, { resolve, reject });
          try {
            worker.postMessage({ id, job });
          } catch (e) {
            this.pending.delete(id);
            reject(e instanceof Error ? e : Error(String(e)));
          }
        }).catch((error: unknown) => {
          if (this.failed && !this.closed) return compile(job);
          throw error;
        });
    }
    return compile(job);
  }
}
