import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { shapeEvidence } from "./shapeEvidence.js";
const requireLocal = createRequire(import.meta.url);
export async function withIfcEngine(bytes, options, consume) {
  const dir =
    options.assetDirectory ?? fileURLToPath(new URL("./ifc/", import.meta.url));
  const { IfcAPI } = requireLocal(join(dir, "web-ifc-api-node.cjs"));
  const api = new IfcAPI();
  let model,
    initialized = false;
  try {
    await api.Init((file) => join(dir, file), true);
    initialized = true;
    const settings = { COORDINATE_TO_ORIGIN: !!options.coordinated };
    model = api.OpenModel(bytes, settings);
    if (!Number.isSafeInteger(model) || model < 0)
      throw Error("IFC backend could not open model");
    return await consume(api, model, settings);
  } finally {
    try {
      if (Number.isSafeInteger(model) && model >= 0) api.CloseModel(model);
    } finally {
      if (initialized) api.Dispose();
    }
  }
}
function part(api, model, placed, ordinal) {
  const geom = api.GetGeometry(model, placed.geometryExpressID);
  try {
    const vertices = new Float32Array(
      api.GetVertexArray(geom.GetVertexData(), geom.GetVertexDataSize()),
    );
    const indices = new Uint32Array(
      api.GetIndexArray(geom.GetIndexData(), geom.GetIndexDataSize()),
    );
    if (
      !vertices.length ||
      vertices.length % 6 ||
      !indices.length ||
      indices.length % 3
    )
      throw Error("不完整的 IFC 分件缓冲");
    return {
      geometryId: placed.geometryExpressID,
      ordinal,
      vertices,
      indices,
      matrix: [...placed.flatTransformation],
    };
  } finally {
    geom.delete();
  }
}
export function evaluateIfcShape(api, model, object, sourceVersion, settings) {
  const product = api.GetLine(model, object.expressId, false);
  if (!product || (product.GlobalId?.value ?? "") !== object.globalId)
    throw Error("IFC 产品身份不符");
  const flat = api.GetFlatMesh(model, object.expressId),
    parts = [],
    issues = [];
  try {
    for (let i = 0; i < flat.geometries.size(); i++) {
      try {
        parts.push(part(api, model, flat.geometries.get(i), i));
      } catch (error) {
        issues.push({ ordinal: i, message: error.message });
      }
    }
  } finally {
    if (typeof flat.delete === "function") flat.delete();
    else flat.geometries?.delete?.();
  }
  const frame = settings.COORDINATE_TO_ORIGIN
    ? {
        kind: "coordination-applied",
        coordinationMatrix: [...api.GetCoordinationMatrix(model)],
      }
    : { kind: "source" };
  const emptyEvidence =
    product.Representation === null && object.representationRef === "$"
      ? "no-source-representation"
      : undefined;
  return shapeEvidence(
    object,
    sourceVersion,
    frame,
    parts,
    issues,
    emptyEvidence,
  );
}
