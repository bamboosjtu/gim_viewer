import type { MobileEntryRange } from "@gim/contracts-native";
import {
  sourceBatch,
  systemMemoryBytes,
  type MobileSourceSession,
} from "../../native/projectSource";
import type { SourceInspection } from "../sourceWorkspace";
import type { Detail, Row, View } from "./modelTypes";
import type {
  MobilePhysicalPlan,
  MobileSceneBindings,
  MobileScenePlan,
} from "./scenePlan";
import type { Input, Output, Query, Ready, Result } from "./protocol";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}
const cancelled = () => new DOMException("工程已关闭", "AbortError");

/** A Worker and its raw-byte replies belong to exactly one native source session. */
class SemanticConnection {
  private readonly worker = import.meta.env.DEV
    ? new Worker(new URL("./semantic.worker.ts", import.meta.url), {
        type: "module",
      })
    : new Worker(new URL("./semantic.worker.ts", import.meta.url));
  private readonly pending = new Map<
    number,
    ReturnType<typeof deferred<Result>>
  >();
  private readonly ready = deferred<Ready>();
  private nextRequest = 0;
  private current?: Extract<Output, { type: "ready" }>;
  private cacheSettled = false;
  private readonly drained = deferred<void>();
  private closed = false;
  readonly abort = () => {
    if (!this.closed) {
      this.invalidate(cancelled());
      if (this.cacheSettled) this.stop();
      else {
        try {
          this.worker.postMessage({ type: "close" } satisfies Input);
        } catch {
          this.stop();
        }
      }
    }
    return this.drained.promise;
  };

  constructor(
    private session: MobileSourceSession,
    private signal: AbortSignal,
    private publishPhysical?: (plan: MobilePhysicalPlan) => void,
    private sourceReusable?: () => void,
  ) {
    signal.addEventListener("abort", this.abort, { once: true });
    this.worker.onerror = (e) =>
      this.dispose(Error(e.message || "工程解析 Worker 失败"));
    this.worker.onmessageerror = () =>
      this.dispose(Error("工程解析 Worker 消息无效"));
    this.worker.onmessage = ({ data }: MessageEvent<Output>) =>
      this.receive(data);
  }
  initialize(message: Extract<Input, { type: "open" }>) {
    try {
      this.worker.postMessage(message);
    } catch (error) {
      this.dispose(error instanceof Error ? error : Error(String(error)));
    }
    return this.ready.promise;
  }
  private invalidate(reason: Error) {
    this.closed = true;
    this.signal.removeEventListener("abort", this.abort);
    this.ready.reject(reason);
    for (const request of this.pending.values()) request.reject(reason);
    this.pending.clear();
  }
  private dispose(reason: Error) {
    if (!this.closed) this.invalidate(reason);
    this.stop();
  }
  private stop() {
    this.worker.terminate();
    this.drained.resolve();
  }
  private receive(message: Output) {
    if (this.closed) {
      if (message.type === "closed") this.stop();
      return;
    }
    switch (message.type) {
      case "physical":
        if (message.sourceSha256 === this.session.sourceSha256)
          this.publishPhysical?.(message.plan);
        break;
      case "memory":
        systemMemoryBytes()
          .then((available) => {
            if (!this.closed)
              this.worker.postMessage({
                type: "memory",
                id: message.id,
                available,
              } satisfies Input);
          })
          .catch((error: Error) => this.dispose(error));
        break;
      case "ready":
        this.current = message;
        if (message.reusablePhysical) this.sourceReusable?.();
        this.ready.resolve(message.summary);
        break;
      case "cache-settled":
        this.settleCache(message.cache);
        break;
      case "read":
        this.read(message.id, message.ranges).catch((error: Error) =>
          this.dispose(error),
        );
        break;
      case "result":
        this.pending.get(message.id)?.resolve(message.value);
        this.pending.delete(message.id);
        break;
      case "error":
        if (message.id === undefined) this.dispose(Error(message.message));
        else {
          this.pending.get(message.id)?.reject(Error(message.message));
          this.pending.delete(message.id);
        }
    }
  }
  private settleCache(cache: Ready["cache"]) {
    this.cacheSettled = true;
    if (this.current) this.current.summary.cache = cache;
  }
  private async read(id: number, ranges: MobileEntryRange[]) {
    try {
      const received = await sourceBatch(this.session, ranges);
      const bytes =
        received instanceof ArrayBuffer
          ? received
          : new Uint8Array(received).buffer;
      if (!this.closed)
        this.worker.postMessage({ type: "bytes", id, bytes } satisfies Input, [
          bytes,
        ]);
    } catch (error) {
      if (!this.closed)
        this.worker.postMessage({
          type: "bytes",
          id,
          error: String(error),
        } satisfies Input);
    }
  }
  roots(view: View) {
    if (this.closed || !this.current) return Promise.reject(cancelled());
    return Promise.resolve(this.current.roots[view].map((row) => ({ ...row })));
  }
  async call<T extends Result>(query: Query): Promise<T> {
    if (this.closed) throw cancelled();
    const id = ++this.nextRequest,
      reply = deferred<Result>();
    this.pending.set(id, reply);
    try {
      this.worker.postMessage({ type: "query", id, query } satisfies Input);
      return (await reply.promise) as T;
    } finally {
      this.pending.delete(id);
    }
  }
}

export function openSemanticModel(
  session: MobileSourceSession,
  inspection: SourceInspection,
  signal: AbortSignal,
  publishPhysical?: (plan: MobilePhysicalPlan) => void,
  sourceReusable?: () => void,
) {
  if (signal.aborted) throw cancelled();
  const connection = new SemanticConnection(
    session,
    signal,
    publishPhysical,
    sourceReusable,
  );
  const initialized = connection.initialize({
    type: "open",
    kind: inspection.kind,
    rootEntry: inspection.rootEntry,
    sourceSha256: session.sourceSha256,
    entries: inspection.entries,
  });
  const ready = initialized.then((summary) => ({
    summary,
    scene: () => connection.call<MobileScenePlan>({ method: "scene" }),
    sceneBindings: () =>
      connection.call<MobileSceneBindings>({ method: "scene-bindings" }),
    roots: (view: View) => connection.roots(view),
    children: (view: View, key: string) =>
      connection.call<Row[]>({ method: "children", view, key }),
    ancestors: (view: View, key: string) =>
      connection.call<string[]>({ method: "ancestors", view, key }),
    search: (view: View, text: string, limit = 100) =>
      connection.call<Row[]>({ method: "search", view, text, limit }),
    detail: (view: View, key: string) =>
      connection.call<Detail>({ method: "detail", view, key }),
  }));
  return { ready, dispose: connection.abort };
}
