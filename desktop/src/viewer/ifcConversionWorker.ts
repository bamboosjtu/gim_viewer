import { transferBytes } from '../shared/ownedBytes.js';
import { IfcImporter } from '@thatopen/fragments';
import {
  beginStationColors,
  stationColorMode,
  type StationColorMode,
} from '@gim/gim-primitives/geometry/stationPalette.js';
import { stationIfcMesh } from '@gim/gim-primitives/geometry/ifcStationPalette.js';
import {
  createWorkerProbe,
  sampleWasmCapacity,
  type WorkerTaskProbe,
} from '../measurement/workerProbe.js';
import type { LoaderSettings } from 'web-ifc';
import { omitIfcOpeningRelations } from './ifcOpeningPolicy.js';
import type { IfcOpeningPolicy } from '../config/features.js';
import {
  IfcAPI,
  IFCMECHANICALFASTENER,
  IFCFASTENER,
  IFCPROJECT,
  IFCSITE,
  IFCBUILDING,
  IFCBUILDINGSTOREY,
  IFCSPACE,
  IFCRELAGGREGATES,
  IFCRELCONTAINEDINSPATIALSTRUCTURE,
} from 'web-ifc';
import {
  RegionalIndexCollector,
  readRegionalSemantics,
  type RegionalIndex,
} from './ifcRegionalData.js';
import { installWebIfcStreamCompatibility } from './webIfcCompatibility.js';
import { importBimFragments, withSharedIfcImport } from './ifcSharedImport.js';
import { streamConnectionGeometry, type ConnectionGeometryBatch } from './ifcConnectionBatches.js';
import { streamEarlyConnection } from './ifcEarlyConnection.js';
import { omitIndexedOpenings } from '../gim/ifcConnectionSubset.js';
import { readConnectionEndpointEvidence } from './ifcConnectionEndpoints.js';
installWebIfcStreamCompatibility();

async function withImportColors<T>(run: () => Promise<T>) {
  if (stationColorMode() === 'original') return run();
  const proto = IfcAPI.prototype,
    stream = Object.getOwnPropertyDescriptor(proto, 'StreamMeshes')!
      .value as IfcAPI['StreamMeshes'];
  proto.StreamMeshes = function (model, ids, consume, scale = true) {
    return stream.call(
      this,
      model,
      ids,
      (flat, i, n) => consume(stationIfcMesh(this, model, flat), i, n),
      scale,
    );
  };
  try {
    return await run();
  } finally {
    proto.StreamMeshes = stream;
  }
}
export interface IfcConversionInput {
  /** Per-task measurement identity when the queue reuses its worker. */
  path?: string;
  colorMode?: StationColorMode;
  bytes: Uint8Array<ArrayBuffer>;
  wasm: { path: string; absolute: boolean };
  webIfcSettings: LoaderSettings;
  openingPolicy?: IfcOpeningPolicy;
  sourceSha256?: string;
  earlyConnections?: boolean;
  reportConversionStart?: boolean;
}
export type IfcConversionOutput = (
  | { type: 'progress'; progress: number }
  | { type: 'stage'; stage: string; elapsedMs: number; meta?: Record<string, number | string> }
  | ({ type: 'regional-batch' } & ConnectionGeometryBatch)
  | {
      type: 'regional-complete';
      objectCount: number;
      sequence: number;
    }
  | {
      type: 'complete';
      bytes: Uint8Array<ArrayBuffer>;
      conversionMs: number;
      removedOpeningRelations?: number;
      regionalIndex?: RegionalIndex;
      coldPipeline?: Record<string, number>;
    }
  | { type: 'error'; message: string; stack?: string }
) & { conversionStart?: { atMs: number; timeOriginMs: number } };

// IfcImporter.process contains synchronous web-ifc calls even though it returns
// a Promise. The existing Fragments worker does not isolate this conversion.
const consumed = new Map<number, () => void>();
async function sourceIdentity(
  input: IfcConversionInput,
  coldPipeline: Record<string, number>,
  takeStart: () => { conversionStart?: { atMs: number; timeOriginMs: number } },
) {
  let sourceSha256 = input.sourceSha256;
  if (input.openingPolicy === 'bim-lod' && !sourceSha256) {
    const hashStarted = performance.now();
    sourceSha256 = [...new Uint8Array(await crypto.subtle.digest('SHA-256', input.bytes))]
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('');
    coldPipeline.sourceHashMs = performance.now() - hashStarted;
    self.postMessage({
      type: 'stage',
      stage: 'source-hash',
      ...takeStart(),
      elapsedMs: coldPipeline.sourceHashMs,
    } satisfies IfcConversionOutput);
  }
  return sourceSha256;
}
async function openIfcApi(wasm: IfcConversionInput['wasm'], trace: WorkerTaskProbe) {
  const api = new IfcAPI();
  api.SetWasmPath(wasm.path, wasm.absolute);
  try {
    await trace.measure('ifc.wasm-init', () => api.Init(undefined, true));
    sampleWasmCapacity(trace, api);
    return api;
  } catch (error) {
    try {
      api.Dispose();
    } catch {
      /* Preserve initialization failure. */
    }
    throw error;
  }
}

function createImporter(input: IfcConversionInput) {
  const importer = new IfcImporter();
  importer.wasm = input.wasm;
  importer.webIfcSettings = input.webIfcSettings;
  if (input.openingPolicy === 'bim-lod') {
    importer.classes.elements.delete(IFCMECHANICALFASTENER);
    importer.classes.elements.delete(IFCFASTENER);
    importer.classes.abstract.clear();
    for (const type of [IFCPROJECT, IFCSITE, IFCBUILDING, IFCBUILDINGSTOREY, IFCSPACE])
      importer.classes.abstract.add(type);
    for (const type of [...importer.relations.keys()])
      if (type !== IFCRELAGGREGATES && type !== IFCRELCONTAINEDINSPATIALSTRUCTURE)
        importer.relations.delete(type);
  }
  return importer;
}

self.onmessage = createWorkerProbe().wrap(
  async (
    event: MessageEvent<IfcConversionInput | { type: 'connection-consumed'; sequence: number }>,
    trace,
  ) => {
    if ('type' in event.data && event.data.type === 'connection-consumed') {
      consumed.get(event.data.sequence)?.();
      consumed.delete(event.data.sequence);
      return;
    }
    const input = event.data as IfcConversionInput;
    beginStationColors(input.colorMode ?? 'original');
    // Piggyback on the first existing reply, not an extra telemetry message.
    let start = input.reportConversionStart
      ? { atMs: performance.now(), timeOriginMs: performance.timeOrigin }
      : undefined;
    const takeStart = () => {
      if (!start) return {};
      const conversionStart = start;
      start = undefined;
      return { conversionStart };
    };
    try {
      let regionalIndex: RegionalIndex | undefined;
      const coldPipeline: Record<string, number> = {};
      let removedOpeningRelations = 0;
      const sourceSha256 = await sourceIdentity(input, coldPipeline, takeStart);
      if (input.openingPolicy === 'omit-rel-voids')
        removedOpeningRelations = omitIfcOpeningRelations(input.bytes);
      const importer = createImporter(input);
      const started = performance.now();
      const progress = (progress: number) =>
        self.postMessage({
          type: 'progress',
          ...takeStart(),
          progress,
        } satisfies IfcConversionOutput);
      let converted: Uint8Array;
      if (input.openingPolicy === 'bim-lod') {
        const openingRelations: RegionalIndex['openingRelations'] = [];
        const emit = async (batch: ConnectionGeometryBatch): Promise<void> => {
          const ack = new Promise<void>((resolve) => consumed.set(batch.sequence, resolve));
          self.postMessage({ type: 'regional-batch', ...batch } satisfies IfcConversionOutput, {
            transfer: (batch.chunks ?? []).map((chunk) => chunk.vertices.buffer as ArrayBuffer),
          });
          await trace.measure('ifc.output-backpressure', () => ack);
        };
        const createApi = () => openIfcApi(input.wasm, trace);
        // The optional prefix owns and disposes its API. A fresh full-source API
        // must open model 0, as required by the installed Fragments importer.
        const early =
          input.earlyConnections !== false
            ? await streamEarlyConnection(createApi, input.bytes, input.webIfcSettings, emit)
            : {
                skipIds: new Set<number>(),
                sequence: 0,
                objectCount: 0,
                profile: {},
                openings: undefined,
                fallback: undefined,
              };
        Object.assign(coldPipeline, early.profile);
        self.postMessage({
          type: 'stage',
          stage: 'early-connection',
          ...takeStart(),
          elapsedMs: Number(early.profile.earlyPreparationMs) || 0,
          meta: {
            objects: early.objectCount,
            ...(early.fallback ? { fallback: early.fallback } : {}),
          },
        } satisfies IfcConversionOutput);
        let stage = performance.now();
        const api = await createApi();
        coldPipeline.wasmInitMs = performance.now() - stage;
        self.postMessage({
          type: 'stage',
          stage: 'wasm-init',
          elapsedMs: coldPipeline.wasmInitMs,
        } satisfies IfcConversionOutput);
        try {
          stage = performance.now();
          if (early.openings) {
            openingRelations.push(
              ...early.openings.map(({ id, host, opening }) => ({ id, host, opening })),
            );
            omitIndexedOpenings(input.bytes, early.openings);
            removedOpeningRelations = early.openings.length;
          } else
            removedOpeningRelations = omitIfcOpeningRelations(
              input.bytes,
              () => false,
              (r) => openingRelations.push(r),
            );
          coldPipeline.preparationMs = performance.now() - stage;
          stage = performance.now();
          const model = api.OpenModel(input.bytes, input.webIfcSettings);
          coldPipeline.openModelMs = performance.now() - stage;
          self.postMessage({
            type: 'stage',
            stage: 'source-open',
            elapsedMs: coldPipeline.openModelMs,
          } satisfies IfcConversionOutput);
          coldPipeline.parsedModels = 1 + (early.profile.earlyParsedModels || 0);
          stage = performance.now();
          if (model < 0) throw Error('IFC derived model failed to open');
          const semantics = {
            ...readRegionalSemantics(api, model),
            openingRelations,
          };
          coldPipeline.semanticsMs = performance.now() - stage;
          stage = performance.now();
          let endpointEvidence: ReturnType<typeof readConnectionEndpointEvidence> | undefined;
          try {
            endpointEvidence = readConnectionEndpointEvidence(api, model);
          } catch (error) {
            coldPipeline.connectionEvidenceUnavailable = 1;
            self.postMessage({
              type: 'stage',
              stage: 'connection-evidence-unavailable',
              elapsedMs: performance.now() - stage,
              meta: { reason: String(error).slice(0, 256) },
            } satisfies IfcConversionOutput);
          }
          coldPipeline.connectionEvidenceMs = performance.now() - stage;
          stage = performance.now();
          const connectionStarted = performance.now();
          const connection = await streamConnectionGeometry(
            api,
            model,
            input.webIfcSettings.COORDINATE_TO_ORIGIN !== false,
            emit,
            {
              skipIds: early.skipIds,
              startSequence: early.sequence,
              initialObjectCount: early.objectCount,
              connectionEndpoints: endpointEvidence,
            },
          );
          coldPipeline.connectionGeometryMs = performance.now() - connectionStarted;
          coldPipeline.connectionFailedObjects = connection.failedObjects.length;
          self.postMessage({
            type: 'regional-complete',
            ...connection,
          } satisfies IfcConversionOutput);
          const collector = new RegionalIndexCollector(
            api,
            model,
            input.webIfcSettings.COORDINATE_TO_ORIGIN !== false,
            undefined,
            endpointEvidence,
          );
          stage = performance.now();
          Object.assign(importer.geometryProcessSettings, {
            gimGeometryBox: collector.geometryBox,
          });
          converted = await importBimFragments(input.bytes, progress, (options) =>
            withSharedIfcImport(
              api,
              model,
              input.bytes,
              input.webIfcSettings,
              collector.observe,
              () => importer.process(options),
            ),
          );
          coldPipeline.importWithBoundsMs = performance.now() - stage;
          stage = performance.now();
          regionalIndex = collector.finish(semantics);
          regionalIndex.sourceSha256 = sourceSha256;
          coldPipeline.remainingIndexMs = performance.now() - stage;
        } finally {
          sampleWasmCapacity(trace, api);
          api.Dispose();
        }
      } else
        converted = await withImportColors(() =>
          importer.process({ bytes: input.bytes, progressCallback: progress }),
        );
      // The one-shot importer owns its result. Never transfer unused builder capacity.
      const bytes = transferBytes(converted, true);
      for (const [stage, ms] of Object.entries(coldPipeline))
        if (stage.endsWith('Ms')) trace.record(`ifc.${stage}`, ms);
      trace.produced({ outputBytes: bytes.byteLength, inputBytes: input.bytes.byteLength });
      trace.reply(
        {
          type: 'complete',
          ...takeStart(),
          bytes,
          conversionMs: performance.now() - started,
          removedOpeningRelations,
          regionalIndex,
          coldPipeline: input.openingPolicy === 'bim-lod' ? coldPipeline : undefined,
        } satisfies IfcConversionOutput,
        { transfer: [bytes.buffer] },
      );
    } catch (error) {
      trace.fail(error);
      self.postMessage({
        type: 'error',
        ...takeStart(),
        message: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      } satisfies IfcConversionOutput);
    }
  },
);
