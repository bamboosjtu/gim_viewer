import { IfcAPI, type FlatMesh } from 'web-ifc';
import { IfcOpeningRelationEditor } from './ifcOpeningPolicy.js';
import { classifyRegionalOpenings } from './ifcRegionalData.js';
import { Matrix4 } from 'three';
import { beginStationColors } from '@gim/gim-primitives/geometry/stationPalette.js';
import {
  stationIfcMesh,
  forgetIfcPalette,
} from '@gim/gim-primitives/geometry/ifcStationPalette.js';
import { STATION_IFC_SEGMENTS, type StationRequest } from '../shared/stationScene.js';
import type { StationPack } from './stationPack.js';
import { normalizeIfcColor } from './ifcObjectFineData.js';
import { releaseIfcFlatMesh } from './ifcWasmHandles.js';

import { ByteLru } from '../utils/byteLru.js';
type Shape = { positions: Float32Array; indices: Uint32Array };
// A geometry ID is only meaningful inside the open IFC source. Keep colour and placement per part.
export function sourceShapes(reader: IfcAPI, id: number) {
  const cache = new ByteLru<Shape>(16 * 1024 * 1024);
  return (geometryId: number) => {
    const key = String(geometryId),
      previous = cache.get(key);
    if (previous) return previous;
    const g = reader.GetGeometry(id, geometryId);
    try {
      const positions = reader.GetVertexArray(g.GetVertexData(), g.GetVertexDataSize()).slice();
      const indices = reader.GetIndexArray(g.GetIndexData(), g.GetIndexDataSize()).slice();
      const shape = { positions, indices };
      cache.set(key, shape, positions.byteLength + indices.byteLength);
      return shape;
    } finally {
      g.delete();
    }
  };
}
type Request = Extract<StationRequest, { type: 'ifc' }>;

let api: IfcAPI | undefined;
function capture(
  reader: IfcAPI,
  id: number,
  flat: FlatMesh,
  transform: Matrix4,
  pack: StationPack,
  input: Request,
  shape: ReturnType<typeof sourceShapes>,
) {
  const placed = stationIfcMesh(reader, id, flat, true);
  let captured = false;
  try {
    for (let i = 0; i < placed.geometries.size(); i++) {
      const part = placed.geometries.get(i);
      const { positions, indices } = shape(part.geometryExpressID);
      if (!positions.length || !indices.length) continue;
      const matrix = new Matrix4()
        .fromArray(part.flatTransformation)
        .premultiply(transform)
        .toArray();
      const { x, y, z, w } = part.color;
      pack.add({
        template: JSON.stringify(['ifc', input.modelId, part.geometryExpressID]),
        source: {
          kind: 'ifc',
          modelId: input.modelId,
          expressId: flat.expressID,
          ...(input.connections.has(flat.expressID) ? { connection: true } : {}),
          label: input.labels.get(flat.expressID),
        },
        positions,
        indices,
        interleaved: true,
        matrix,
        color: normalizeIfcColor([x, y, z, w]),
      });
      captured = true;
    }
    return captured;
  } finally {
    releaseIfcFlatMesh(flat);
  }
}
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
function openStationModel(reader: IfcAPI, input: Request, pack: StationPack) {
  const open = () => {
    const id = reader.OpenModel(input.bytes, {
      COORDINATE_TO_ORIGIN: false,
      CIRCLE_SEGMENTS: STATION_IFC_SEGMENTS,
    });
    if (id < 0) throw Error('无法读取 IFC');
    return id;
  };
  const id = open();
  const { openings, referenceSpan, unitScale } = input;
  pack.openRelations += openings.length;
  if (!openings.length || !tinyVoids(referenceSpan, unitScale)) return id;
  let removed = 0;
  try {
    const { small, unknown } = classifyRegionalOpenings(
      reader,
      id,
      { objects: [], openingRelations: openings, unitScale },
      new Set(openings.map((r) => r.host)),
    );
    pack.unknownOpenings += unknown;
    if (small.length) removed = new IfcOpeningRelationEditor(input.bytes).omit(small);
  } catch (error) {
    reader.CloseModel(id);
    throw error;
  }
  if (!removed) return id;
  pack.deferredOpenings += removed;
  reader.CloseModel(id);
  return open();
}
/** Capture from the original IFC using the station opening policy.
 * Coordinate alignment is supplied by the corresponding live IFC runtime. */
export async function addFile(input: Request, pack: StationPack) {
  beginStationColors(input.colors);
  if (!api) {
    api = new IfcAPI();
    api.SetWasmPath(input.wasm.path, input.wasm.absolute);
    await api.Init(undefined, true);
  }
  const reader = api;
  const id = openStationModel(reader, input, pack);
  try {
    const transform = new Matrix4().fromArray(input.matrix);
    const shape = sourceShapes(reader, id);
    const remaining = new Set(input.connections);
    let drawable = false;
    reader.StreamAllMeshes(id, (flat) => {
      const expressId = flat.expressID;
      if (capture(reader, id, flat, transform, pack, input, shape)) {
        drawable = true;
        remaining.delete(expressId);
      }
    });
    if (remaining.size) throw Error('IFC 连接构件覆盖不完整');
    return drawable;
  } finally {
    forgetIfcPalette(reader);
    reader.CloseModel(id);
  }
}
