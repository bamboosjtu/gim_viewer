import { IfcAPI, IFCPROJECT, IFCRELVOIDSELEMENT } from "web-ifc";
import { Vector3 } from "three";
import { beginStationColors } from "@gim/gim-primitives/geometry/stationPalette.js";
import {
  stationIfcMesh,
  forgetIfcPalette,
} from "@gim/gim-primitives/geometry/ifcStationPalette.js";
import { IfcOpeningRelationEditor } from "@gim/gim-primitives/ifcOpeningPolicy.js";
import {
  readRegionalSemantics,
  classifyRegionalOpenings,
} from "@gim/gim-primitives/ifcRegionPolicy.js";
import type {
  DetailInput,
  IfcDetailId,
  IfcDetailReply,
} from "./ifcDetailProtocol";

const api = new IfcAPI();
let model = -1,
  original: Uint8Array<ArrayBuffer>,
  level: 1 | 2,
  editor: IfcOpeningRelationEditor;
let semantics: ReturnType<typeof readRegionalSemantics> | undefined;
const checkedHosts = new Set<number>();
function openModel() {
  forgetIfcPalette(api);
  model = api.OpenModel(original, { COORDINATE_TO_ORIGIN: false });
  if (model < 0) throw Error("IFC 来源模型无法打开");
}
async function open(data: Extract<DetailInput, { type: "open" }>) {
  beginStationColors(data.colorMode ?? "original");
  original = new Uint8Array(data.bytes);
  level = data.lod;
  await api.Init(() => data.wasmUrl, true);
  openModel();
  if (level === 1) {
    editor = new IfcOpeningRelationEditor(original);
    try {
      semantics = readRegionalSemantics(
        api,
        model,
        IFCRELVOIDSELEMENT,
        IFCPROJECT,
      );
    } catch {
      semantics = undefined;
    } // An unknown unit leaves the original openings intact.
  }
}
function region(ids: IfcDetailId[]) {
  if (level !== 1 || !semantics) return;
  const hosts = new Set(
    ids.map((o) => o.expressId).filter((id) => !checkedHosts.has(id)),
  );
  if (!hosts.size) return;
  const { small } = classifyRegionalOpenings(
    api,
    model,
    semantics,
    hosts,
    Vector3,
  );
  for (const id of hosts) checkedHosts.add(id);
  if (!editor.omit(small)) return;
  api.CloseModel(model);
  openModel();
}
function object(
  id: IfcDetailId,
  meshes: IfcDetailReply["meshes"],
): IfcDetailReply["objects"][number] {
  const row = api.GetLine(model, id.expressId, false) as
    { GlobalId?: { value?: string } } | undefined;
  if (!row || String(row.GlobalId?.value ?? "") !== id.globalId)
    throw Error("IFC 来源对象身份不符");
  const wasm = api.wasmModule as {
    GetFlatMesh: IfcAPI["GetFlatMesh"] & { argCount?: number };
  };
  const originalMesh =
    wasm.GetFlatMesh.argCount === 2
      ? wasm.GetFlatMesh(model, id.expressId)
      : api.GetFlatMesh(model, id.expressId);
  const flat = stationIfcMesh(api, model, originalMesh, true, row);
  const parts: IfcDetailReply["objects"][number]["parts"] = [];
  try {
    for (let i = 0; i < flat.geometries.size(); i++) {
      const p = flat.geometries.get(i),
        geometryId = p.geometryExpressID;
      if (!meshes.has(geometryId)) {
        const g = api.GetGeometry(model, geometryId);
        try {
          if (!g.GetIndexDataSize()) continue;
          meshes.set(geometryId, {
            vertices: new Float32Array(
              api.GetVertexArray(g.GetVertexData(), g.GetVertexDataSize()),
            ),
            indices: new Uint32Array(
              api.GetIndexArray(g.GetIndexData(), g.GetIndexDataSize()),
            ),
          });
        } finally {
          g.delete();
        }
      }
      const c = p.color;
      parts.push({
        geometryId,
        matrix: [...p.flatTransformation],
        color:
          c.x === 0 && c.y === 0 && c.z === 0 && c.w === 0
            ? [180 / 255, 180 / 255, 178 / 255, 1]
            : [c.x, c.y, c.z, c.w > 0 ? c.w : 1],
      });
    }
  } finally {
    if (typeof originalMesh.delete === "function") originalMesh.delete();
    else (originalMesh.geometries as { delete?: () => void }).delete?.();
  }
  return { ...id, parts };
}
self.onmessage = async ({ data }: MessageEvent<DetailInput>) => {
  try {
    if (data.type === "open") {
      await open(data);
      self.postMessage({ id: data.id });
      return;
    }
    region(data.objects);
    const meshes: IfcDetailReply["meshes"] = new Map();
    const objects = data.objects.map((id) => {
      try {
        return object(id, meshes);
      } catch (e) {
        return { ...id, parts: [], error: String(e) };
      }
    });
    const result: IfcDetailReply = { objects, meshes };
    self.postMessage(
      { id: data.id, result },
      {
        transfer: [...meshes.values()].flatMap((g) => [
          g.vertices.buffer,
          g.indices.buffer,
        ]),
      },
    );
  } catch (e) {
    self.postMessage({ id: data.id, error: String(e) });
  }
};
