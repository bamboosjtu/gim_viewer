import type { EngineeringSources } from '../../gim/engineering/buildSources.js';
import type { EngineeringSnapshot } from '../../engineering/types.js';
import type {
  IfcSpatialObject,
  IfcSpatialNode,
  SpatialModelSummary,
} from '../../gim/ifcSpatialParser.js';
import type { EngineeringNavigationData } from '../../gim/engineering/navigation.js';
import type { SourceGeometryOccurrenceCatalog } from '../../gim/engineering/geometryOccurrences.js';
import type {
  EngineeringCacheDomain,
  EngineeringCacheIdentity,
  EngineeringCacheResult,
} from '../cache/engineeringCacheCodec.js';
import type { EngineeringWorkerPayload } from './engineeringWorkerTransport.js';
import type { EngineeringNavigationCacheProjection } from '../cache/engineeringNavigationCache.js';
import type {
  EvidenceInventory,
  EvidencePage,
  EvidenceQuery,
  EvidenceRange,
} from '../../engineering/evidence.js';

export interface EngineeringExtractSummary {
  ifcPaths: string[];
  sourceRecords: number;
  familyPaths?: string[];
}
export interface EngineeringEvidenceCheckpoint {
  bytes: Uint8Array;
  identity: EngineeringCacheIdentity;
  sourceRevision: number;
  buildSequence: number;
  snapshot: EvidenceInventory;
}
export const ENGINEERING_SOURCE_BATCH_BYTES = 8 * 1024 * 1024;
export const ENGINEERING_SOURCE_BATCH_FILES = 256;
/** A bounded immutable carrier; offsets describe original file bytes, not text characters. */
export interface EngineeringSourceBatch {
  blob: Blob;
  entries: Array<{ path: string; offset: number; length: number }>;
}
export interface EngineeringSourceInput {
  batches: EngineeringSourceBatch[];
  files: Array<{ path: string; blob: Blob }>;
  errors: Array<{ path: string; message: string }>;
}
export interface EngineeringBuildResult {
  evidenceRevision?: number;
  cacheDiagnostics?: Record<string, string>;
  stageErrors?: Record<string, string>;
  sources: EngineeringSources;
  snapshot: EngineeringSnapshot;
  navigation: EngineeringNavigationData;
  navigationCacheHit?: boolean;
  entityCacheHit?: boolean;
  buildId?: number;
  cachePlan?: EngineeringCacheDomain[];
  metrics?: {
    buildMs: number;
    transportEncodeMs: number;
    transportBytes: number;
    hydrateMs?: number;
  };
  cacheError?: string;
  /** Set when a complete source/entity body exceeds the cache budget. The
   * snapshot remains usable; persistence is explicitly disabled, not partial. */
  cacheDisabled?: string;
}
export type EngineeringWorkerCommand =
  | {
      type: 'init';
      matrixMode?: import('@gim/gim-sdk/parser').MatrixReadMode;
      scope: string;
      paths: string[];
      graphReferences?: boolean;
    }
  | {
      type: 'files';
      files: Array<{ path: string; blob?: Blob; bytes?: Uint8Array }>;
      errors?: Array<{ path: string; message: string }>;
    }
  | { type: 'packed-files'; batch: EngineeringSourceBatch }
  | { type: 'source-files'; readId: number; input?: EngineeringSourceInput; error?: string }
  | { type: 'extract-geometry'; retainForCache?: boolean }
  | { type: 'encode-geometry-cache' }
  | { type: 'extract' }
  | { type: 'evidence-snapshot'; entryIds?: readonly string[] }
  | { type: 'evidence-query'; query: EvidenceQuery }
  | { type: 'evidence-ensure'; range: EvidenceRange }
  | { type: 'evidence-read'; path: string }
  | { type: 'release-model'; buildId?: number }
  | { type: 'checkpoint-evidence' }
  | { type: 'restore-evidence-checkpoint'; checkpoint: EngineeringEvidenceCheckpoint }
  | { type: 'recognize-evidence'; identity?: EngineeringCacheIdentity }
  | {
      type: 'encode-cache';
      buildId: number;
      domain: EngineeringCacheDomain;
      projection?: EngineeringNavigationCacheProjection;
    }
  | {
      type: 'assemble';
      objects: IfcSpatialObject[];
      models: SpatialModelSummary[];
      nodes?: IfcSpatialNode[];
      identity?: EngineeringCacheIdentity;
    }
  | {
      type: 'restore';
      sourceBytes: Uint8Array;
      entityBytes?: Uint8Array;
      navigationBytes?: Uint8Array;
      identity: EngineeringCacheIdentity;
    };
export type EngineeringWorkerRequest = EngineeringWorkerCommand & { requestId: number };
export type EngineeringWorkerReply =
  | import('./engineeringInventory.js').InventoryChunk
  | {
      type: 'evidence-checkpoint';
      checkpoint?: EngineeringEvidenceCheckpoint;
      size?: import('./engineeringInventory.js').InventorySize;
    }
  | { type: 'evidence'; snapshot?: EvidenceInventory; page?: EvidencePage; bytes?: Uint8Array }
  | { type: 'ready' }
  | {
      type: 'progress';
      stage: 'source-index' | 'source-traverse' | 'source-sort';
      completed: number;
    }
  | { type: 'read-sources'; readId: number; paths: string[] }
  | { type: 'geometry'; catalog: SourceGeometryOccurrenceCatalog }
  | { type: 'geometry-cache'; bytes?: Uint8Array }
  | { type: 'graph'; summary: EngineeringExtractSummary }
  | { type: 'model'; result: EngineeringWorkerPayload; releasableBuildId?: number }
  | { type: 'cache'; result: EngineeringCacheResult }
  | { type: 'error'; message: string };
export type EngineeringWorkerResponse = EngineeringWorkerReply & { requestId: number };
