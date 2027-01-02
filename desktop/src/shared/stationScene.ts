/** Single-purpose immutable draw cache. Source units here are viewer metres (Y up). */
export type SceneSource =
  | {
      kind: 'dev';
      placement: { root: string };
      devPath?: string;
      assemblyPath?: string;
      referencePath?: string;
      label?: string;
    }
  | { kind: 'ifc'; modelId: string; expressId: number; label?: string; connection?: true };
// For a 60 degree reference view the nearest possible surface is half a
// station diagonal away. Only defer a <=50 mm cut below one projected pixel.
export function tinyVoids(span: number, unit: number) {
  return (
    Number.isFinite(span) &&
    span > 0 &&
    Number.isFinite(unit) &&
    unit > 0 &&
    (0.05 * 1080) / (span * Math.tan(Math.PI / 6)) < 1
  );
}
export class StationFrameChanged extends Error {}
export const STATION_IFC_SEGMENTS = 32;
export const RANGE = 10;
export interface SceneBlock {
  kind: 'surface' | 'line' | 'glass';
  origin: number[];
  scale: number;
  vertices: number;
  indices: number;
  data: ArrayBuffer;
  offset?: number;
  extent?: [number, number, number, number, number, number];
  /** World box, first index, index count, first vertex, vertex count per occurrence. */
  matrices?: Float32Array;
  ranges: Float32Array;
  sources: SceneSource[];
}
export type SceneKey = { fine?: boolean; projectId: number; identity: string };
export interface StationDirectory {
  nonMeshIfc?: Map<string, 'spatial-only' | 'plan-annotations'>;
  viewLevels?: Map<string, 1 | 2>;
  models: [string, string][];
  anchor: number[];
  diagnostics: Map<string, import('../gim/geometry/geometryDiagnostics.js').GeometryDiagnostic>;
  base: readonly import('./deviceRuntime.js').DevBaseEvidence[];
  counts: Record<string, number>;
}
export interface StationHost {
  directory: StationDirectory;
  scene: Omit<StationScene, 'blocks'>;
  activateTools?: () => void;
  openTools?: (
    pose?: Pose,
    command?: import('./viewerCommands.js').ViewerCommand | 'patrol',
  ) => void;
  focus: (
    scope: import('./selectionContracts.js').EngineeringSelectionScope | null,
    fit: boolean,
  ) => void;
  refine: (root?: string, level?: 0 | 1 | 2) => Promise<void>;
  close: () => void;
}
export interface StationReceipt {
  generation: string;
  pages: number;
  blocks: number;
  roots: number;
  models: number;
  spatialOnly: number;
  planAnnotations: number;
  objects: number;
  connectionObjects: number;
  triangles: number;
  eligible: boolean;
}
export interface StationScene extends SceneKey {
  focus?: { min: number[]; max: number[] };
  receipt?: StationReceipt;
  directory?: StationDirectory;
  version: 1;
  blocks: SceneBlock[];
  min: number[];
  max: number[];
  devRoots: number;
  ifcFiles: number;
  triangles: number;
  lines: number;
  bytes: number;
}
export interface ScenePart {
  sharedPlacement?: boolean;
  template?: string;
  source: SceneSource;
  positions: Float32Array;
  normals?: Float32Array;
  interleaved?: boolean;
  indices?: Uint8Array | Uint16Array | Uint32Array;
  matrix: number[];
  color: number[];
  line?: 'strip' | 'pairs' | 'loop';
}
export type Pose = { eye: number[]; target: number[] };
export type StationMode = 'orbit' | 'distance' | 'section' | 'walk' | 'patrol';
export type StationTool =
  | { action: 'door' }
  | { action: 'roles'; rows: Map<string, Map<number, string>> }
  | { action: 'mode'; mode: StationMode }
  | { action: 'slice'; axis: 0 | 1 | 2; ratio: number; reverse: boolean }
  | { action: 'point'; x: number; y: number }
  | { action: 'step'; forward: number; side: number; rise: number };
export type StationRequest =
  | { type: 'tool'; command: StationTool; revision: number }
  | { type: 'open'; key: SceneKey; canvas: OffscreenCanvas; width: number; height: number }
  | { type: 'size'; width: number; height: number }
  | { type: 'move'; mode: 'pan' | 'rotate' | 'zoom' | 'home'; x: number; y: number }
  | { type: 'dev'; parts: ScenePart[]; roots: number }
  | { type: 'pick'; x: number; y: number; part: boolean; serial: number }
  | {
      type: 'ifc';
      modelId: string;
      openings: { id: number; host: number; opening: number }[];
      unitScale: number;
      referenceSpan: number;
      labels: Map<number, string>;
      connections: Set<number>;
      indexedObjects: number;
      bytes: Uint8Array;
      matrix: number[];
      wasm: { path: string; absolute: boolean };
      colors: 'standard' | 'original';
    }
  | { type: 'select'; targets: SceneSource[]; fit: boolean }
  | { type: 'detail'; serial: number; root: string; level: number; parts: ScenePart[] }
  | {
      type: 'save';
      directory: StationDirectory;
      key: SceneKey;
      devRoots: number;
      ifcFiles: number;
    };
export type StationResponse =
  | { type: 'preview'; draws: number }
  | {
      type: 'tool';
      revision: number;
      message: string;
      pose: Pose;
      frame: number;
      points: number[][];
      walking: boolean;
    }
  | { type: 'detail'; serial: number; level: number; triangles: number; error?: string }
  | { type: 'saved' }
  | { type: 'miss' | 'ack' | 'failed'; reason?: string }
  | { type: 'picked'; serial: number; source?: SceneSource; part: boolean }
  | { type: 'pose'; pose: Pose; frame: number }
  | {
      type: 'shown';
      scene: Omit<StationScene, 'blocks'>;
      draws: number;
      pose?: Pose;
      readMs?: number;
    };
export const SCENE_LIMIT = 1536 * 1024 * 1024;
export const align4 = (bytes: number) => Math.ceil(bytes / 4) * 4;
export function sceneLayout(vertices: number, indices: number, scale: number) {
  const normal = align4(vertices * (scale === 0 ? 12 : 6));
  const color = normal + align4(vertices * 3);
  const index = color + vertices * 4;
  return { normal, color, index, size: index + indices * (vertices > 65535 ? 4 : 2) };
}
export function validScene(s: StationScene, k: SceneKey) {
  if (
    !s ||
    s.version !== 1 ||
    s.projectId !== k.projectId ||
    s.identity !== k.identity ||
    !s.blocks?.length ||
    s.blocks.length > 8192
  )
    return false;
  const vector = (p: number[]) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);
  if (!vector(s.min) || !vector(s.max) || s.min.some((v, i) => v > s.max[i])) return false;
  let bytes = 0,
    triangles = 0,
    lines = 0;
  for (const b of s.blocks) {
    if (
      !vector(b.origin) ||
      !Number.isFinite(b.scale) ||
      b.scale < 0 ||
      !['line', 'surface', 'glass'].includes(b.kind)
    )
      return false;
    if (![b.vertices, b.indices].every((n) => Number.isSafeInteger(n) && n > 0 && n < SCENE_LIMIT))
      return false;
    if (!(b.data instanceof ArrayBuffer) || !validBuffer(b)) return false;
    if (
      !(b.ranges instanceof Float32Array) ||
      !b.sources?.length ||
      b.ranges.length !== b.sources.length * RANGE
    )
      return false;
    if (
      b.matrices &&
      (!(b.matrices instanceof Float32Array) || b.matrices.length !== 16 * b.sources.length)
    )
      return false;
    bytes +=
      sceneLayout(b.vertices, b.indices, b.scale).size +
      b.ranges.byteLength +
      (b.matrices?.byteLength ?? 0);
    if (b.kind === 'line') lines += b.indices / 2;
    else triangles += (b.indices / 3) * (b.matrices ? b.sources.length : 1);
  }
  return (
    bytes === s.bytes && bytes <= SCENE_LIMIT && triangles === s.triangles && lines === s.lines
  );
}

function validBuffer(b: SceneBlock) {
  const length = sceneLayout(b.vertices, b.indices, b.scale).size;
  return b.offset === undefined
    ? b.data.byteLength === length
    : Number.isSafeInteger(b.offset) &&
        b.offset >= 0 &&
        b.offset % 4 === 0 &&
        b.offset + length <= b.data.byteLength;
}
