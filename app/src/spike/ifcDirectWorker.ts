import { IfcAPI, type FlatMesh } from "web-ifc";

export interface ProbePart {
  vertices: Float32Array<ArrayBuffer>;
  indices: Uint32Array<ArrayBuffer>;
  matrix: number[];
  color: [number, number, number];
}

function readParts(api: IfcAPI, model: number, expressId: number): ProbePart[] {
  const flat: FlatMesh =
    api.wasmModule.GetFlatMesh.argCount === 2
      ? api.wasmModule.GetFlatMesh(model, expressId)
      : api.GetFlatMesh(model, expressId);
  const parts: ProbePart[] = [];
  try {
    for (let i = 0; i < flat.geometries.size(); i++) {
      const part = flat.geometries.get(i);
      const geom = api.GetGeometry(model, part.geometryExpressID);
      try {
        if (!geom.GetIndexDataSize()) continue;
        parts.push({
          vertices: new Float32Array(
            api.GetVertexArray(geom.GetVertexData(), geom.GetVertexDataSize()),
          ),
          indices: new Uint32Array(
            api.GetIndexArray(geom.GetIndexData(), geom.GetIndexDataSize()),
          ),
          matrix: [...part.flatTransformation],
          color: [part.color.x, part.color.y, part.color.z],
        });
      } finally {
        geom.delete();
      }
    }
  } finally {
    if (typeof flat.delete === "function") flat.delete();
    else (flat.geometries as { delete?: () => void }).delete?.();
  }
  return parts;
}

/** Independent web-ifc capability probe. Its measured scope is one real product. */
function firstRenderable(api: IfcAPI, model: number) {
  for (const { typeID } of api.GetAllTypesOfModel(model)) {
    if (!api.IsIfcElement(typeID)) continue;
    const ids = api.GetLineIDsWithType(model, typeID);
    try {
      for (let i = 0; i < ids.size(); i++) {
        const expressId = ids.get(i);
        const parts = readParts(api, model, expressId);
        if (parts.length) return { expressId, parts };
      }
    } finally {
      (ids as { delete?: () => void }).delete?.();
    }
  }
  throw new Error("IFC has no drawable product in the direct web-ifc probe");
}

self.onmessage = async ({
  data,
}: MessageEvent<{ bytes: ArrayBuffer; wasmUrl: string }>) => {
  const api = new IfcAPI();
  let model = -1;
  try {
    await api.Init(() => data.wasmUrl, true);
    model = api.OpenModel(new Uint8Array(data.bytes), {
      COORDINATE_TO_ORIGIN: true,
    });
    if (model < 0) throw new Error("web-ifc could not open the source");
    const result = firstRenderable(api, model);
    api.CloseModel(model);
    model = -1;
    api.Dispose();
    self.postMessage(result, {
      transfer: result.parts.flatMap((p) => [
        p.vertices.buffer,
        p.indices.buffer,
      ]),
    });
  } catch (error) {
    try {
      if (model >= 0) api.CloseModel(model);
      if (api.wasmModule) api.Dispose();
    } finally {
      self.postMessage({ error: String(error) });
    }
  }
};
