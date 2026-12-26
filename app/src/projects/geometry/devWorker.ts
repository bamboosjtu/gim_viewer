import type { GeometryLod } from "@gim/gim-sdk/geometry";
import {
  sourceBatch,
  type MobileSourceSession,
  type SourceEntry,
} from "../../native/projectSource";
import type { DevTemplate } from "./devTemplate";
import type { DevInput, DevOutput } from "./devWorkerProtocol";
import { ModelMemoryError } from "../modelMemory";

/** One worker interleaves DEV assembly work with at most one native source batch in flight. */
export class DevWorker {
  private readonly worker = import.meta.env.DEV
    ? new Worker(new URL("./dev.worker.ts", import.meta.url), {
        type: "module",
      })
    : new Worker(new URL("./dev.worker.ts", import.meta.url));
  private id = 0;
  private closed = false;
  private pending = new Map<
    number,
    {
      resolve: (result: { template: DevTemplate; cached: boolean }) => void;
      reject: (error: Error) => void;
    }
  >();
  constructor(
    private readonly session: MobileSourceSession,
    entries: SourceEntry[],
    matrixLayout?: import("@gim/gim-sdk/parser").MatrixLayout,
  ) {
    this.worker.onmessage = ({ data }: MessageEvent<DevOutput>) => {
      this.receive(data).catch((error: Error) => this.dispose(error));
    };
    this.worker.onerror = (event) =>
      this.dispose(Error(event.message || "DEV Worker 启动失败"));
    this.worker.onmessageerror = () =>
      this.dispose(Error("DEV Worker 消息无效"));
    this.worker.postMessage({
      type: "open",
      entries,
      sha: session.sourceSha256,
      matrixLayout,
    } satisfies DevInput);
  }
  private async receive(data: DevOutput) {
    if (this.closed) return;
    if (data.type === "read") {
      try {
        const raw = await sourceBatch(this.session, data.ranges);
        const bytes =
          raw instanceof ArrayBuffer ? raw : new Uint8Array(raw).buffer;
        if (!this.closed)
          this.worker.postMessage(
            { type: "bytes", id: data.id, data: bytes } satisfies DevInput,
            [bytes],
          );
      } catch (error) {
        if (!this.closed)
          this.worker.postMessage({
            type: "bytes",
            id: data.id,
            error: String(error),
          } satisfies DevInput);
      }
      return;
    }
    const request = this.pending.get(data.id);
    this.pending.delete(data.id);
    if (data.type === "error")
      request?.reject(
        data.memoryDeferred
          ? new ModelMemoryError("DEV 编译")
          : Error(data.message),
      );
    else request?.resolve(data);
  }
  compile(path: string, lod: GeometryLod, availableMemory?: number | null) {
    return new Promise<{ template: DevTemplate; cached: boolean }>(
      (resolve, reject) => {
        if (this.closed) {
          reject(Error("DEV Worker 已关闭"));
          return;
        }
        const id = ++this.id;
        this.pending.set(id, { resolve, reject });
        try {
          this.worker.postMessage({
            type: "build",
            id,
            path,
            lod,
            availableMemory,
          } satisfies DevInput);
        } catch (error) {
          this.pending.delete(id);
          reject(error instanceof Error ? error : Error(String(error)));
        }
      },
    );
  }
  trimCache() {
    if (!this.closed)
      this.worker.postMessage({ type: "trim" } satisfies DevInput);
  }
  dispose(error: Error = new DOMException("工程已关闭", "AbortError")) {
    if (this.closed) return;
    this.closed = true;
    this.worker.terminate();
    for (const request of this.pending.values()) request.reject(error);
    this.pending.clear();
  }
}
