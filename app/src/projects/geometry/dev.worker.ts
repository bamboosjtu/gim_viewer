import {
  GEOMETRY_CACHE_VERSION,
  type MobileEntryRange,
} from "@gim/contracts-native";
import { SemanticSourceReader } from "../semantic/sourceReader";
import { createSemanticCache } from "../semantic/cache";
import { DevTemplateCompiler, type DevTemplate } from "./devTemplate";
import { createDevCsgBackend } from "../viewer/devCsgBackend";
import { ModelMemoryError } from "../modelMemory";
import type { DevInput, DevOutput } from "./devWorkerProtocol";

declare const __GIM_DEV_TEMPLATE_BUILD__: string;
const fingerprint =
  typeof __GIM_DEV_TEMPLATE_BUILD__ === "string"
    ? __GIM_DEV_TEMPLATE_BUILD__
    : "";
const policy =
  fingerprint &&
  [GEOMETRY_CACHE_VERSION, "mobile-dev-template-v1", fingerprint].join("|");
let compiler: DevTemplateCompiler,
  source: SemanticSourceReader,
  cache: ReturnType<typeof createSemanticCache> | undefined;
let nextRead = 0,
  managedCacheBytes = 0;
let work = Promise.resolve();
const visitedMedium = new Set<string>();
let availableMemory: number | null = null;
const reads = new Map<
  number,
  { read: (data: ArrayBuffer) => void; error: (error: Error) => void }
>();
const send = (message: DevOutput) => self.postMessage(message);
function transfer(ranges: MobileEntryRange[]): Promise<ArrayBuffer> {
  const id = ++nextRead;
  return new Promise((read, error) => {
    reads.set(id, { read, error });
    send({ type: "read", id, ranges });
  });
}
async function build(input: Extract<DevInput, { type: "build" }>) {
  availableMemory = input.availableMemory ?? null;
  const { id, path, lod } = input,
    domain = JSON.stringify(["dev", path, lod]);
  try {
    const saved = (
      lod === 2 ? undefined : await cache?.load(domain, policy)
    ) as DevTemplate | undefined;
    if (
      saved?.path === path &&
      saved.lod === lod &&
      saved.meshes instanceof Map &&
      Array.isArray(saved.parts)
    ) {
      managedCacheBytes += saved.bytes;
      send({ type: "template", id, cached: true, template: saved });
      return;
    }
    const template = await compiler.build(path, lod, availableMemory);
    // Reply first. The cached geometry remains owned by the Worker.
    send({ type: "template", id, cached: false, template });
    const storeLevel = lod === 0 || (lod === 1 && visitedMedium.has(path));
    if (lod === 1) visitedMedium.add(path);
    if (
      cache &&
      storeLevel &&
      !template.retryable &&
      managedCacheBytes + template.bytes <= 160 * 1024 * 1024
    ) {
      managedCacheBytes += template.bytes;
      await cache.save(domain, policy, template);
      await cache.flush();
    }
  } catch (error) {
    send({
      type: "error",
      id,
      message: String(error),
      memoryDeferred: error instanceof ModelMemoryError,
    });
  }
}
self.onmessage = ({ data }: MessageEvent<DevInput>) => {
  if (data.type === "open") {
    visitedMedium.clear();
    source = new SemanticSourceReader(data.entries, transfer, undefined, () =>
      Promise.resolve(availableMemory),
    );
    compiler = new DevTemplateCompiler(
      data.entries,
      {
        read: source.read,
        prefetch: source.prefetch,
        readBinary: (path) => source.readBinary(path),
      },
      data.sha,
      createDevCsgBackend,
    );
    cache = policy ? createSemanticCache(data.sha) : undefined;
  } else if (data.type === "bytes") {
    const reply = reads.get(data.id);
    reads.delete(data.id);
    if (data.data) reply?.read(data.data);
    else reply?.error(Error(data.error));
  } else if (data.type === "trim") {
    work = work.then(() => {
      compiler.trimCaches();
      source.trimCache();
    });
  } else {
    work = work.then(() => build(data));
  }
};
