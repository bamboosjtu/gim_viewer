import type { MobileEntryRange } from "@gim/contracts-native";
import { createSemanticCache } from "./cache";
import { buildMobileModel, type MobileModel } from "./model";
import { SemanticSourceReader } from "./sourceReader";
import type { Init, Input, Output, Query } from "./protocol";

let model: MobileModel | undefined,
  nextRead = 0;
const reads = new Map<
  number,
  { resolve: (bytes: ArrayBuffer) => void; reject: (error: Error) => void }
>();
const send = (message: Output) => self.postMessage(message);
const memoryRequests = new Map<number, (available: number | null) => void>();
function memory() {
  if (controller.signal.aborted) return Promise.resolve(null);
  const id = ++nextRead;
  return new Promise<number | null>((resolve) => {
    memoryRequests.set(id, resolve);
    send({ type: "memory", id });
  });
}
const controller = new AbortController();
let cache: ReturnType<typeof createSemanticCache> | undefined;
let draining: Promise<void> | undefined;
function finishCache() {
  if (!cache) return Promise.resolve();
  const owned = cache;
  return (draining ??= owned.flush().finally(() => owned.close()));
}
async function close() {
  controller.abort();
  for (const read of reads.values())
    read.reject(new DOMException("工程已关闭", "AbortError"));
  reads.clear();
  for (const resolve of memoryRequests.values()) resolve(null);
  memoryRequests.clear();
  try {
    await finishCache();
  } finally {
    send({ type: "closed" });
  }
}
function transfer(ranges: MobileEntryRange[]): Promise<ArrayBuffer> {
  if (controller.signal.aborted)
    return Promise.reject(new DOMException("工程已关闭", "AbortError"));
  return new Promise((resolve, reject) => {
    const id = ++nextRead;
    reads.set(id, { resolve, reject });
    send({ type: "read", id, ranges });
  });
}
async function open(input: Init) {
  const signal = controller.signal;
  const reader = new SemanticSourceReader(
    input.entries,
    transfer,
    signal,
    memory,
  );
  cache = createSemanticCache(input.sourceSha256);
  model = await buildMobileModel({
    ...input,
    signal,
    cache,
    readText: reader.read,
    readIfcSegments: reader.readIfcSegments,
    prefetchDocuments: reader.prefetch,
    publishPhysical: (plan) =>
      send({ type: "physical", sourceSha256: input.sourceSha256, plan }),
  });
  if (signal.aborted) return;
  send({
    type: "ready",
    // Each tree has at most one root. Publish it before IndexedDB snapshots
    // the source domain so the first row never queues behind a cache write.
    roots: {
      inventory: model.roots("inventory"),
      composition: model.roots("composition"),
      source: model.roots("source"),
      assembly: model.roots("assembly"),
    },
    reusablePhysical: model.reusablePhysical,
    summary: {
      ...model.summary,
      io: reader.counts,
      cache: {
        reads: cache.reads,
        writes: cache.writes,
        failures: cache.failures,
      },
    },
  });
  await finishCache();
  if (signal.aborted) return;
  send({
    type: "cache-settled",
    cache: {
      reads: cache.reads,
      writes: cache.writes,
      failures: cache.failures,
    },
  });
}
function query(q: Query) {
  if (!model) throw Error("模型尚未就绪");
  switch (q.method) {
    case "scene": {
      if (!model.scene) throw Error("工程没有可用的几何目录");
      return model.scene();
    }
    case "scene-bindings": {
      if (!model.scene) throw Error("工程没有可用的几何目录");
      const { bindings, membership, sourceRows, ownerRows } = model.scene();
      return { bindings, membership, sourceRows, ownerRows };
    }
    case "children":
      return model.children(q.view, q.key);
    case "ancestors":
      return model.ancestors(q.view, q.key);
    case "search":
      return model.search(q.view, q.text, q.limit);
    case "detail":
      return model.detail(q.view, q.key);
  }
}
self.onmessage = async ({ data }: MessageEvent<Input>) => {
  try {
    if (data.type === "close") await close();
    else if (controller.signal.aborted) return;
    else if (data.type === "memory") {
      memoryRequests.get(data.id)?.(data.available);
      memoryRequests.delete(data.id);
    } else if (data.type === "bytes") {
      const waiting = reads.get(data.id);
      reads.delete(data.id);
      if (data.bytes) waiting?.resolve(data.bytes);
      else waiting?.reject(Error(data.error ?? "读取条目失败"));
    } else if (data.type === "open") await open(data);
    else send({ type: "result", id: data.id, value: await query(data.query) });
  } catch (error) {
    if (controller.signal.aborted) return;
    send({
      type: "error",
      id: data.type === "query" ? data.id : undefined,
      message: String(error),
    });
  }
};
