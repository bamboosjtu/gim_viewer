import { spatialText } from '../../../../gim/ifcSpatialSourceReader.js';
import {
  SubstationSpatialIndexBuilder,
  type SubstationSpatialIndex,
  type SubstationSpatialIndexObserver,
  type IfcSpatialReadProfile,
} from '../../../../gim/ifcSpatialParser.js';
import type { CbmNode, FileDevEntry, IfcEntry } from '../../../../gim/types.js';
import { createWorkerProbe } from '../../../../measurement/workerProbe.js';
import {
  encodeSubstationSpatialCache,
  SUBSTATION_SPATIAL_SEMANTIC_VERSION,
  SUBSTATION_PARSER_DOMAIN_VERSION,
  type SubstationSpatialSnapshotMetadata,
  type EncodedSpatialCache,
} from '../../../../infrastructure/cache/substationSpatialCodec.js';

export type SpatialWorkerCommand =
  | {
      type: 'init';
      tree: CbmNode | null;
      relations: FileDevEntry[];
      propertyNames?: readonly string[];
    }
  | {
      type: 'model';
      entry: IfcEntry;
      bytes: ArrayBuffer | null;
      text: string | null;
      blob?: Blob;
      read: IfcSpatialReadProfile;
    }
  | { type: 'finish'; cacheMetadata?: SubstationSpatialSnapshotMetadata };
export type SpatialWorkerRequest = SpatialWorkerCommand & { requestId: number };
export type SpatialWorkerResponse =
  | { type: 'ready'; requestId: number }
  | {
      type: 'complete';
      requestId: number;
      index: SubstationSpatialIndex;
      cache?: EncodedSpatialCache;
    }
  | { type: 'error'; requestId: number; message: string }
  | { type: 'diagnostic'; event: keyof SubstationSpatialIndexObserver; profile: unknown };

let builder: SubstationSpatialIndexBuilder;
const observer: SubstationSpatialIndexObserver = {
  onStepScan: (profile) =>
    self.postMessage({
      type: 'diagnostic',
      event: 'onStepScan',
      profile,
    } satisfies SpatialWorkerResponse),
  onModelParsed: (profile) =>
    self.postMessage({
      type: 'diagnostic',
      event: 'onModelParsed',
      profile,
    } satisfies SpatialWorkerResponse),
  onFinalize: (profile) =>
    self.postMessage({
      type: 'diagnostic',
      event: 'onFinalize',
      profile,
    } satisfies SpatialWorkerResponse),
};

async function readModel(request: Extract<SpatialWorkerRequest, { type: 'model' }>) {
  let { bytes } = request,
    { readMs, error } = request.read;
  if (request.blob) {
    const started = performance.now();
    try {
      bytes = await request.blob.arrayBuffer();
    } catch (cause) {
      error = String(cause);
    }
    readMs += performance.now() - started;
  }
  const started = performance.now();
  const text = request.text ?? (bytes === null ? null : spatialText(bytes));
  const profile = {
    ...request.read,
    bytes: bytes?.byteLength ?? request.read.bytes,
    readMs,
    decodeMs: performance.now() - started,
    ...(error ? { error } : {}),
  };
  return { text, profile };
}

self.onmessage = createWorkerProbe().wrap(
  async (event: MessageEvent<SpatialWorkerRequest>, trace) => {
    const request = event.data;
    try {
      if (request.type === 'init')
        builder = new SubstationSpatialIndexBuilder(
          request.tree,
          request.relations,
          observer,
          request.propertyNames,
        );
      else if (request.type === 'model') {
        const { text, profile } = await readModel(request);
        self.postMessage({
          type: 'diagnostic',
          event: 'onModelRead',
          profile,
        } satisfies SpatialWorkerResponse);
        trace.record('spatial.source-read', profile.readMs, { bytes: profile.bytes });
        trace.sync('spatial.scan-and-model', () =>
          builder.addIfcModel(request.entry, text, profile.bytes),
        );
      } else {
        const index = trace.sync('spatial.finalize', () => builder.finalize());
        let cache: EncodedSpatialCache | undefined;
        if (request.cacheMetadata) {
          try {
            cache = trace.sync('spatial.cache-encode', () =>
              encodeSubstationSpatialCache(index, request.cacheMetadata!),
            );
          } catch (error) {
            cache = {
              sourceSha256: request.cacheMetadata.sourceSha256.trim(),
              parserVersion:
                request.cacheMetadata.parserVersion ?? SUBSTATION_PARSER_DOMAIN_VERSION,
              cacheVersion: SUBSTATION_SPATIAL_SEMANTIC_VERSION,
              error: String(error),
            };
          }
        }
        trace.produced();
        trace.reply(
          {
            type: 'complete',
            requestId: request.requestId,
            index,
            ...(cache ? { cache } : {}),
          } satisfies SpatialWorkerResponse,
          cache?.bytes ? [cache.bytes.buffer] : undefined,
        );
        return;
      }
      trace.produced();
      trace.reply({ type: 'ready', requestId: request.requestId } satisfies SpatialWorkerResponse);
    } catch (error) {
      trace.fail(error);
      self.postMessage({
        type: 'error',
        requestId: request.requestId,
        message: error instanceof Error ? error.message : String(error),
      } satisfies SpatialWorkerResponse);
    }
  },
);
