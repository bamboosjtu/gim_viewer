import {
  GEOMETRY_CACHE_VERSION,
  type MobileEntryRange,
} from "@gim/contracts-native";
import { SemanticSourceReader } from "../semantic/sourceReader";
import { createSemanticCache } from "../semantic/cache";
import { DevTemplateCache } from "./devTemplateCache";
import {
  DevTemplateCompiler,
  devTemplateTransfers,
  type DevTemplate,
} from "./devTemplate";
import { createDevCsgBackend } from "../viewer/devCsgBackend";
import { heapHeadroom, ModelMemoryError } from "../modelMemory";
import {
  DEV_BUILD_WINDOW,
  type DevInput,
  type DevOutput,
} from "./devWorkerProtocol";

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
  cache: DevTemplateCache | undefined;
type Build = Extract<DevInput, { type: "build" }>;
type Job = {
  input: Build;
  domain: string;
  budget: number;
  task: ReturnType<DevTemplateCompiler["start"]>;
};
let nextRead = 0;
let sourceTail = Promise.resolve();
let advancing = false;
let scheduled = false;
let sliceChannel: MessageChannel | undefined;
let trimRequested = false;
let current: Job | undefined;
const admitted = new Map<number, Job>();
const ready: Job[] = [];
const reads = new Map<
  number,
  { read: (data: ArrayBuffer) => void; error: (error: Error) => void }
>();
const send = (message: DevOutput, transfers: Transferable[] = []) =>
  self.postMessage(message, transfers);
function transfer(ranges: MobileEntryRange[]): Promise<ArrayBuffer> {
  const request = sourceTail.then(() => requestBytes(ranges));
  sourceTail = request.then(
    () => {},
    () => {},
  );
  return request;
}
function requestBytes(ranges: MobileEntryRange[]): Promise<ArrayBuffer> {
  const id = ++nextRead;
  return new Promise((read, error) => {
    reads.set(id, { read, error });
    send({ type: "read", id, ranges });
  });
}
function headroom(job: Job) {
  let retained = cache?.retainedBytes ?? 0;
  for (const other of admitted.values())
    if (other !== job) retained += other.task.retainedBytes();
  return Math.max(0, job.budget - retained);
}
function failed(job: Job, error: unknown) {
  admitted.delete(job.input.id);
  send({
    type: "error",
    id: job.input.id,
    message: String(error),
    memoryDeferred: error instanceof ModelMemoryError,
  });
}
async function publish(job: Job, template: DevTemplate, cached: boolean) {
  try {
    const retained =
      !cached && (await cache?.retainForWrite(job.domain, template));
    send(
      { type: "template", id: job.input.id, cached, template },
      retained
        ? []
        : devTemplateTransfers(
            template,
            cached ? undefined : compiler.retainedLeafBuffers,
          ),
    );
    admitted.delete(job.input.id);
  } catch (error) {
    failed(job, error);
  }
}
async function prepare(input: Build) {
  if (admitted.has(input.id) || admitted.size >= DEV_BUILD_WINDOW) {
    send({
      type: "error",
      id: input.id,
      message: "DEV Worker 请求超过在途额度",
    });
    return;
  }
  const { path, lod } = input;
  const job: Job = {
    input,
    domain: JSON.stringify(["dev", path, lod]),
    budget: Math.min(
      input.availableMemory ?? Infinity,
      heapHeadroom() ?? Infinity,
    ),
    task: compiler.start(path, lod, () => headroom(job)),
  };
  admitted.set(input.id, job);
  try {
    const saved = await cache?.load(job.domain, path, lod);
    if (saved) await publish(job, saved, true);
    else {
      ready.push(job);
      kick();
    }
  } catch (error) {
    failed(job, error);
  }
}
async function runSlice(job: Job) {
  const deadline = performance.now() + 8;
  for (let edges = 0; edges < 32; edges++) {
    const next = await job.task.steps.next();
    if (next.done) {
      // Persistence and cache lookup can wait independently of the edge queue.
      publish(job, next.value, false).catch((error: unknown) =>
        failed(job, error),
      );
      return;
    }
    if (trimRequested || performance.now() >= deadline) break;
  }
  ready.push(job);
}
function kick() {
  if (advancing || scheduled) return;
  if (trimRequested) {
    trimRequested = false;
    compiler.trimCaches();
    source.trimCache();
  }
  const job = ready.shift();
  if (!job) {
    releaseSliceChannel();
    return;
  }
  advancing = true;
  current = job;
  runSlice(job)
    .catch((error: unknown) => failed(job, error))
    .finally(() => {
      current = undefined;
      advancing = false;
      if (ready.length || trimRequested) scheduleSlice();
      else releaseSliceChannel();
    })
    .catch((error: unknown) => failed(job, error));
}
function scheduleSlice() {
  // Yield to Worker messages without paying the nested timer clamp per slice.
  scheduled = true;
  if (!sliceChannel) {
    sliceChannel = new MessageChannel();
    sliceChannel.port1.onmessage = () => {
      scheduled = false;
      kick();
    };
  }
  sliceChannel.port2.postMessage(null);
}
function releaseSliceChannel() {
  sliceChannel?.port1.close();
  sliceChannel?.port2.close();
  sliceChannel = undefined;
}
self.onmessage = ({ data }: MessageEvent<DevInput>) => {
  if (data.type === "open") {
    source = new SemanticSourceReader(data.entries, transfer, undefined, () => {
      const available = current ? headroom(current) : Infinity;
      return Promise.resolve(Number.isFinite(available) ? available : null);
    });
    compiler = new DevTemplateCompiler(
      data.entries,
      {
        read: source.read,
        prefetch: source.prefetch,
        readBinary: (path) => source.readBinary(path),
      },
      data.sha,
      createDevCsgBackend,
      data.matrixLayout,
    );
    cache = policy
      ? new DevTemplateCache(
          createSemanticCache(data.sha),
          policy +
            "|auto-matrix-v1|" +
            (data.matrixLayout ?? "project-column-major"),
        )
      : undefined;
  } else if (data.type === "bytes") {
    const reply = reads.get(data.id);
    reads.delete(data.id);
    if (data.data) reply?.read(data.data);
    else reply?.error(Error(data.error));
  } else if (data.type === "trim") {
    trimRequested = true;
    kick();
  } else {
    prepare(data).catch((error: unknown) => {
      send({ type: "error", id: data.id, message: String(error) });
    });
  }
};
