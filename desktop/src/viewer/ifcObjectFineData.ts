import { releaseIfcFlatMesh } from './ifcWasmHandles.js';
import { stationIfcMesh } from '@gim/gim-primitives/geometry/ifcStationPalette.js';
import type { PatrolMeshPart as ObjectFinePart } from '@gim/patrol-core/doors';
import type { IfcCoordinateFrame, IfcObjectInput } from '@gim/gim-sdk/geometry';
import type { IfcAPI } from 'web-ifc';

export type { PatrolMeshPart as ObjectFinePart } from '@gim/patrol-core/doors';
const DEFAULT_IFC_COLOR = [180 / 255, 180 / 255, 178 / 255, 1];
/** Match the Blender importer: a missing/transparent IFC colour is neutral stone, not black. */
export function normalizeIfcColor(raw: readonly number[]): number[] {
  const [r = 0, g = 0, b = 0, a = 0] = raw;
  if (![r, g, b, a].every(Number.isFinite)) return [...DEFAULT_IFC_COLOR];
  if (r === 0 && g === 0 && b === 0 && a === 0) return [...DEFAULT_IFC_COLOR];
  return [r, g, b, a > 0 ? a : 1];
}
export interface ObjectFineResult {
  expressId: number;
  globalId: string;
  ifcType: string;
  /** Cached regional results from source-coordinate workers may omit the frame. */
  frame?: IfcCoordinateFrame;
  emptyEvidence?: IfcObjectInput['emptyEvidence'];
  parts: ObjectFinePart[];
  geometryMs: number;
  wasmHeapBytes: number;
  coordinationMatrix: number[];
}
/** Exactly one source product; GetFlatMesh does not stream/convert the entire file. */
export function extractIfcObjectFine(
  api: IfcAPI,
  model: number,
  expressId: number,
  globalId: string,
  templates = new Map<number, { vertices: Float32Array; indices: Uint32Array }>(),
  placementSpace: IfcCoordinateFrame['kind'] = 'source',
  appearanceModel = model,
): ObjectFineResult {
  const entity = api.GetLine(model, expressId, false) as
    { GlobalId?: { value?: string }; type: number; Representation?: unknown } | undefined;
  if (!entity || String(entity.GlobalId?.value ?? '') !== globalId)
    throw new Error('IFC object identity mismatch');
  const started = performance.now(),
    flat = api.GetFlatMesh(model, expressId),
    view = stationIfcMesh(
      api,
      appearanceModel,
      flat,
      true,
      appearanceModel === model ? entity : undefined,
    ),
    parts: ObjectFinePart[] = [];
  try {
    for (let i = 0; i < flat.geometries.size(); i++) {
      const placed = view.geometries.get(i);
      let template = templates.get(placed.geometryExpressID);
      if (!template) {
        const geometry = api.GetGeometry(model, placed.geometryExpressID);
        try {
          template = {
            vertices: new Float32Array(
              api.GetVertexArray(geometry.GetVertexData(), geometry.GetVertexDataSize()),
            ),
            indices: new Uint32Array(
              api.GetIndexArray(geometry.GetIndexData(), geometry.GetIndexDataSize()),
            ),
          };
          templates.set(placed.geometryExpressID, template);
        } finally {
          geometry.delete();
        }
      }
      parts.push({
        geometryId: placed.geometryExpressID,
        ...template,
        matrix: [...placed.flatTransformation],
        color: normalizeIfcColor([placed.color.x, placed.color.y, placed.color.z, placed.color.w]),
      });
    }
  } finally {
    releaseIfcFlatMesh(flat);
  }
  const coordinationMatrix = api.GetCoordinationMatrix(model);
  const frame: IfcCoordinateFrame =
    placementSpace === 'source'
      ? { kind: 'source' }
      : { kind: 'coordination-applied', coordinationMatrix };
  return {
    expressId,
    globalId,
    frame,
    ...(!parts.length && entity.Representation === null
      ? { emptyEvidence: 'no-source-representation' as const }
      : {}),
    ifcType: api.GetNameFromTypeCode(entity.type),
    parts,
    geometryMs: performance.now() - started,
    wasmHeapBytes: (api.wasmModule as { HEAPU8?: Uint8Array } | undefined)?.HEAPU8?.byteLength ?? 0,
    coordinationMatrix,
  };
}

/** Only for replies relinquishing ownership; regional retained templates use separate copies. */
export function fineTransferList(result: ObjectFineResult) {
  return [...new Set(result.parts.flatMap((p) => [p.vertices.buffer, p.indices.buffer]))];
}
