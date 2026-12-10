import type { RegionalIndex } from './ifcRegionalData.js';
import type { InspectorIfcProperties as RegionalProperties } from '../shared/inspectorIfcProperties.js';
import type { ObjectFineResult } from './ifcObjectFineData.js';
export type RegionalCommand =
  | {
      type: 'open';
      colorMode?: import('@gim/gim-primitives/geometry/stationPalette.js').StationColorMode;
      bytes: Uint8Array<ArrayBuffer>;
      index: RegionalIndex;
      wasm: { path: string; absolute: boolean };
    }
  | { type: 'patrol-catalog' }
  | { type: 'patrol-mesh'; expressId: number; globalId: string }
  | { type: 'prepare-region'; objects: number[] }
  | { type: 'region'; objects: { expressId: number; globalId: string }[] }
  | { type: 'properties'; expressId: number };
export type RegionalRequest = RegionalCommand & { id: number };
export interface WorkerReplies {
  open: unknown;
  'patrol-catalog': import('./patrol/ifcNavigationSource.js').IfcNavigationCatalog;
  'patrol-mesh': ObjectFineResult;
  'prepare-region': { small: number[]; retained: number; unknown: number };
  region: ObjectFineResult[];
  properties: RegionalProperties;
}
export type RegionalMessage =
  | { stage: string; elapsedMs?: number; records?: number; reason?: string }
  | { id: number; error?: string; sourceUnavailable?: boolean; data?: unknown };
