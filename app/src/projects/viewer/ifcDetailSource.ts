import { stationColorMode } from "@gim/gim-primitives/geometry/stationPalette.js";
import wasmUrl from "web-ifc/web-ifc.wasm?url";
import workerUrl from "./ifcDetail.worker.ts?worker&url";
import type { IfcDetailId, IfcDetailReply } from "./ifcDetailProtocol";
import type { WorkActivity } from "./workActivity";

/** All callers use the scene's serial work queue. At most one original web-ifc model is resident. */
export class IfcDetailSource {
  private worker?: Worker;
  private key?: string;
  private sequence = 0;
  private waiting?: {
    id: number;
    resolve: (result?: IfcDetailReply) => void;
    reject: (error: Error) => void;
  };
  private idle?: ReturnType<typeof setTimeout>;
  private closed = false;
  private controller = new AbortController();
  constructor(
    private activity: WorkActivity,
    private read: (path: string, signal: AbortSignal) => Promise<ArrayBuffer>,
  ) {}
  private send(
    payload: Record<string, unknown>,
    transfer: Transferable[] = [],
  ) {
    return new Promise<IfcDetailReply | undefined>((resolve, reject) => {
      const id = ++this.sequence;
      this.waiting = { id, resolve, reject };
      try {
        this.worker!.postMessage({ ...payload, id }, transfer);
      } catch (e) {
        this.waiting = undefined;
        reject(Error(String(e)));
      }
    });
  }
  private async open(path: string, lod: 1 | 2) {
    const key = JSON.stringify([path, lod]);
    if (this.key === key && this.worker) return;
    this.release();
    const signal = this.controller.signal;
    const bytes = await this.read(path, signal);
    if (this.closed || signal.aborted)
      throw new DOMException("IFC 来源任务已结束", "AbortError");
    const worker = new Worker(workerUrl);
    this.worker = worker;
    worker.onmessage = (
      event: MessageEvent<{
        id: number;
        error?: string;
        result?: IfcDetailReply;
      }>,
    ) => {
      const w = this.waiting;
      if (!w || w.id !== event.data.id || this.worker !== worker) return;
      this.waiting = undefined;
      if (event.data.error) w.reject(Error(event.data.error));
      else w.resolve(event.data.result);
    };
    worker.onerror = (e) =>
      this.release(Error(e.message || "IFC 细化 Worker 失败"));
    worker.onmessageerror = () => this.release(Error("IFC 细化结果无效"));
    await this.send(
      {
        type: "open",
        colorMode: stationColorMode(),
        bytes,
        wasmUrl: new URL(wasmUrl, document.baseURI).href,
        lod,
      },
      [bytes],
    );
    this.key = key;
  }
  async objects(path: string, lod: 1 | 2, objects: IfcDetailId[]) {
    clearTimeout(this.idle);
    const cancel = this.activity.foregroundTimeout(120000, () =>
      this.release(Error("IFC 细化任务无响应")),
    );
    try {
      await this.open(path, lod);
      const result = await this.send({ type: "objects", objects });
      if (!result) throw Error("IFC 细化缺少输出");
      return result;
    } catch (error) {
      this.release();
      throw error;
    } finally {
      cancel();
      if (!this.closed) this.idle = setTimeout(() => this.release(), 30000);
    }
  }
  release(
    error = new DOMException("IFC 细化任务已结束", "AbortError") as Error,
  ) {
    this.controller.abort();
    this.controller = new AbortController();
    this.waiting?.reject(error);
    this.waiting = undefined;
    this.worker?.terminate();
    this.worker = undefined;
    this.key = undefined;
    clearTimeout(this.idle);
  }
  dispose() {
    this.closed = true;
    this.release();
  }
}
