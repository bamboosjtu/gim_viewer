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
) {
  const placed = stationIfcMesh(reader, id, flat, true);
  try {
    for (let i = 0; i < placed.geometries.size(); i++) {
      const part = placed.geometries.get(i),
        g = reader.GetGeometry(id, part.geometryExpressID);
      try {
        const positions = reader.GetVertexArray(g.GetVertexData(), g.GetVertexDataSize()).slice();
        const indices = reader.GetIndexArray(g.GetIndexData(), g.GetIndexDataSize()).slice();
        const matrix = new Matrix4()
          .fromArray(part.flatTransformation)
          .premultiply(transform)
          .toArray();
        const { x, y, z, w } = part.color;
        pack.add({
          template: 'ifc:' + pack.ifcFiles + ':' + part.geometryExpressID,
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
      } finally {
        g.delete();
      }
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
    reader.StreamAllMeshes(id, (flat) => capture(reader, id, flat, transform, pack, input));
    pack.ifcFiles++;
  } finally {
    forgetIfcPalette(reader);
    reader.CloseModel(id);
  }
}
