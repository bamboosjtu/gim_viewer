import { IfcAPI, type FlatMesh } from 'web-ifc';
import { Matrix4 } from 'three';
import { beginStationColors } from '@gim/gim-primitives/geometry/stationPalette.js';
import {
  stationIfcMesh,
  forgetIfcPalette,
} from '@gim/gim-primitives/geometry/ifcStationPalette.js';
import type { StationRequest } from '../shared/stationScene.js';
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
import { omitIfcOpeningRelations } from './ifcOpeningPolicy.js';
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
  try {
    for (let i = 0; i < placed.geometries.size(); i++) {
      const part = placed.geometries.get(i);
      const { positions, indices } = shape(part.geometryExpressID);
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
          label: input.labels.get(flat.expressID),
        },
        positions,
        indices,
        interleaved: true,
        matrix,
        color: normalizeIfcColor([x, y, z, w]),
      });
    }
  } finally {
    releaseIfcFlatMesh(flat);
  }
}
/** Capture from the original IFC before the far-view opening and fastener policy.
 * Coordinate alignment is supplied by the corresponding live IFC runtime. */
export async function addFile(input: Request, pack: StationPack) {
  beginStationColors(input.colors);
  if (!api) {
    api = new IfcAPI();
    api.SetWasmPath(input.wasm.path, input.wasm.absolute);
    await api.Init(undefined, true);
  }
  const reader = api;
  if (input.bytes.byteLength > 16 * 1024 * 1024)
    pack.openings += omitIfcOpeningRelations(input.bytes);
  const id = reader.OpenModel(input.bytes, { COORDINATE_TO_ORIGIN: false, CIRCLE_SEGMENTS: 24 });
  if (id < 0) throw Error('无法读取 IFC');
  try {
    const transform = new Matrix4().fromArray(input.matrix);
    const shape = sourceShapes(reader, id);
    reader.StreamAllMeshes(id, (flat) => capture(reader, id, flat, transform, pack, input, shape));
    pack.ifcFiles++;
  } finally {
    forgetIfcPalette(reader);
    reader.CloseModel(id);
  }
}
