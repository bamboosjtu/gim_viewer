import { setImmediate as yieldToHost } from "node:timers/promises";
import { catalog } from "@gim/validate-core";
import { createIfcModelId, sourceScalar } from "@gim/gim-sdk/source";
import { readIfcMetadata } from "./step.js";
import { evaluateIfcShape, withIfcEngine } from "./geometry.js";

const sdkSource = (o) => "ifc:" + JSON.stringify([o.modelId, o.expressId]);
const address = (o) => ({
  kind: "ifc",
  modelId: o.modelId,
  expressId: o.expressId,
  globalId: o.globalId,
});
export async function collectIfcModels(reader, paths, b, options) {
  const models = [],
    objects = [],
    nodes = [];
  if (paths.length)
    b.project.ifcProvider = {
      adapterVersion: "0.1.0",
      engineVersion: null,
      settings: { COORDINATE_TO_ORIGIN: false },
    };
  const pathsById = new Map();
  for (const path of paths) {
    const id = createIfcModelId(path),
      candidates = pathsById.get(id) ?? [];
    candidates.push(path);
    pathsById.set(id, candidates);
  }
  for (const path of paths) {
    options.signal?.throwIfAborted();
    const id = createIfcModelId(path);
    const candidates = pathsById.get(id);
    if (candidates.length > 1) {
      const scope = b.scope(
        path,
        path,
        "ifc-identity",
        "not-read",
        "not-run",
        undefined,
        { modelId: id, capability: "ifc-identity" },
      );
      scope.collectionRequired = true;
      b.diagnostic(
        "ambiguous-ifc-model",
        "多个归档条目对应同一逻辑模型标识",
        scope,
        candidates.map((p) => b.locate(p, p, { kind: "file" })),
      );
      models.push({
        entryPath: path,
        modelId: id,
        objects: [],
        parseError: "ambiguous-ifc-model",
      });
      continue;
    }
    let bytes;
    try {
      bytes = await reader.readBytes(path);
      const model = readIfcMetadata(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes),
        path,
      );
      models.push(model);
      for (const o of model.objects) objects.push(o);
      for (const n of model.nodes ?? []) nodes.push(n);
      const scope = b.scope(
        id,
        path,
        "ifc-identity",
        "complete",
        model.diagnostics.length ? "partial" : "ok",
        undefined,
        { modelId: id, capability: "ifc-identity", schema: model.schema },
      );
      scope.collectionRequired = !!model.diagnostics.length;
      for (const issue of model.diagnostics)
        b.diagnostic(issue.code, issue.code + " #" + issue.expressId, scope, [
          b.locate(id, path, { kind: "record", recordId: issue.expressId }),
        ]);
    } catch (e) {
      const scope = b.scope(
        id,
        path,
        "ifc-identity",
        bytes ? "complete" : "failed",
        bytes ? "unsupported" : "not-run",
        undefined,
        { modelId: id, capability: "ifc-identity" },
      );
      scope.collectionRequired = true;
      b.diagnostic("ifc-read", e.message, scope);
      models.push({
        entryPath: path,
        modelId: id,
        objects: [],
        parseError: e.message,
      });
    }
  }
  return { models, objects, nodes };
}

function emitProperties(b, o, owner, schema) {
  const sid = sdkSource(o);
  for (const g of o.propertySets) {
    const info = {
      capability: "ifc-properties",
      schema,
      modelId: o.modelId,
      expressId: o.expressId,
      propertySetId: g.id,
      applicability: g.applicability,
    };
    const scope = b.scope(
      sid,
      o.sourcePath,
      g.name,
      "complete",
      g.truncated || o.propertyDataDeferred ? "partial" : "ok",
      owner,
      info,
    );
    if (scope.parseStatus !== "ok")
      b.diagnostic(
        "ifc-properties-incomplete",
        "属性集存在未解析的关系或值",
        scope,
      );
    for (const v of g.values) {
      const locationId = b.locate(sid, o.sourcePath, {
        ...address(o),
        propertySetId: g.id,
        propertyId: v.id,
        applicability: g.applicability,
        field: v.name,
      });
      b.project.attributes.push({
        entityId: owner,
        scopeId: scope.scopeId,
        locationId,
        keys: [v.name],
        raw: v.raw,
        normalizedValue: v.value,
        rawType: v.dataType,
        unit: v.unit,
        section: g.name,
      });
    }
  }
  if (o.propertyDataDeferred && !o.propertySets.length) {
    const s = b.scope(
      sid,
      o.sourcePath,
      "ifc-properties",
      "complete",
      "partial",
      owner,
      {
        capability: "ifc-properties",
        schema,
        modelId: o.modelId,
        expressId: o.expressId,
      },
    );
    b.diagnostic("ifc-properties-incomplete", "无法枚举对象的全部属性集", s);
  }
}
function requestedTargets(project, options, dimension) {
  if (
    options.filters?.dimensions &&
    !options.filters.dimensions.includes(dimension)
  )
    return new Set();
  const rules = new Set(
    catalog.rules
      .filter(
        (r) =>
          r.dimension === dimension &&
          r.evidenceRequired.carriers.includes("IFC"),
      )
      .map((r) => r.entityTypeId),
  );
  return new Set(
    project.entities
      .filter(
        (e) =>
          rules.has(e.entityTypeId) &&
          (!options.filters?.entityTypes?.length ||
            options.filters.entityTypes.includes(e.entityTypeId)),
      )
      .map((e) => e.id),
  );
}
function saveShape(b, o, owner, schema, shape) {
  const sid = sdkSource(o),
    good = shape.availability === "available" || shape.availability === "empty";
  const scope = b.scope(
    sid,
    o.sourcePath,
    "源表示",
    "complete",
    good ? "ok" : "partial",
    owner,
    {
      schema,
      capability: "ifc-geometry",
      modelId: o.modelId,
      expressId: o.expressId,
    },
  );
  scope.collectionRequired = !good;
  scope.availability = shape.availability;
  scope.frame = shape.frame;
  scope.range = shape.range;
  scope.partCount = shape.parts.length;
  scope.emptyEvidence = shape.emptyEvidence;
  const locationId = b.locate(sid, o.sourcePath, address(o));
  for (const d of shape.diagnostics)
    b.diagnostic(
      d.code ?? "ifc-geometry",
      d.message ?? "IFC 几何读取不完整",
      scope,
      [locationId],
    );
  b.project.representations.push({
    entityId: owner,
    key: "源表示",
    value: shape.parts.length > 0,
    scopeId: scope.scopeId,
    locationId,
    complete: good,
    availability: shape.availability,
    range: shape.range,
    parts: shape.parts,
    unit: shape.unit,
  });
}
async function modelShapes(reader, b, model, objects, owners, options) {
  try {
    const bytes = await reader.readBytes(model.entryPath);
    await withIfcEngine(bytes, options, async (api, handle, settings) => {
      if (api.GetModelSchema(handle).toUpperCase() !== model.schema)
        throw Error("IFC schema 与源记录不符");
      b.project.ifcProvider.engineVersion = IFC_ENGINE_VERSION;
      b.project.ifcProvider.settings = settings;
      for (const [i, o] of objects.entries()) {
        if (i % 32 === 0) await yieldToHost();
        options.signal?.throwIfAborted();
        let shape;
        try {
          shape = evaluateIfcShape(
            api,
            handle,
            o,
            b.project.input.sha256,
            settings,
          );
        } catch (e) {
          shape = {
            availability: "unavailable",
            parts: [],
            diagnostics: [{ code: "ifc-shape", message: e.message }],
          };
        }
        saveShape(b, o, owners.get(sdkSource(o)), model.schema, shape);
      }
    });
  } catch (e) {
    options.signal?.throwIfAborted();
    for (const o of objects)
      saveShape(b, o, owners.get(sdkSource(o)), model.schema, {
        availability: "unavailable",
        parts: [],
        diagnostics: [{ code: "ifc-backend", message: e.message }],
      });
  }
}
export async function bindIfcEvidence(
  reader,
  b,
  models,
  owners,
  graph,
  options,
) {
  const wanted = requestedTargets(b.project, options, "geometry"),
    attributes = requestedTargets(b.project, options, "attribute"),
    guids = new Map();
  for (const m of models) {
    const byGuid = new Map(),
      geometry = [];
    const containers = new Map((m.nodes ?? []).map((node) => [node.key, node]));
    for (const o of m.objects) {
      const sid = sdkSource(o),
        owner = owners.get(sid);
      if (owner && /^IFCDOOR(?:STANDARDCASE)?$/.test(o.ifcType)) {
        const building = o.spatialKeys.some((key) => {
          const seen = new Set();
          let n = containers.get(key);
          while (n && !seen.has(n.key)) {
            if (n.kind === "building") return true;
            seen.add(n.key);
            n = containers.get(n.parentKey);
          }
          return false;
        });
        if (building)
          (b.project.context.objectContexts ??= []).push({
            targetId: owner,
            conditions: { buildingContext: true },
            origin: sid,
          });
      }
      if (attributes.has(owner)) emitProperties(b, o, owner, m.schema);
      const location = b.locate(sid, o.sourcePath, address(o));
      if (o.globalId) {
        const group = byGuid.get(o.globalId) ?? [];
        group.push(location);
        byGuid.set(o.globalId, group);
      }
      if (wanted.has(owner)) geometry.push(o);
    }
    guids.set(m.entryPath, byGuid);
    if (geometry.length)
      await modelShapes(reader, b, m, geometry, owners, options);
  }
  const docs = new Map(graph.documents.map((doc) => [doc.path, doc]));
  for (const ref of b.project.references) {
    if (ref.field.toUpperCase() !== "IFCFILE") continue;
    const doc = docs.get(b.locations.get(ref.fromLocationId)?.path);
    const guid = doc && sourceScalar(doc, "IFCGUID");
    if (!guid || guid.status !== "resolved") continue;
    ref.toLocationIds = ref.toLocationIds.flatMap((id) => {
      const hits = guids.get(b.locations.get(id)?.path);
      return (
        hits?.get(guid.value) ??
        hits?.get(guid.value.replace(/\$$/, "")) ?? [id]
      );
    });
    if (ref.toLocationIds.length > 1) ref.status = "ambiguous";
  }
}
