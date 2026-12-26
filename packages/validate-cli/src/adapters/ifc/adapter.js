import { catalog, presenceTargetTypes } from "@gim/validate-core";
import { createIfcModelId } from "@gim/gim-sdk/source";
import { emitIfcProperties } from "./properties.js";
import { readIfcMetadata } from "./step.js";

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

function requestedTargets(project, options, dimension) {
  if (
    options.filters?.dimensions &&
    !options.filters.dimensions.includes(dimension)
  )
    return new Set();
  const rules = project.recognitionVersion
    ? presenceTargetTypes(project.context.defaults?.stage ?? "preliminary")
    : new Set(
        catalog.rules
          .filter(
            (r) =>
              r.dimension === dimension &&
              r.evidenceRequired.carriers.includes("IFC"),
          )
          .map((r) => r.entityTypeId),
      );
  const ownerTypes = new Map(
    project.entities.map((e) => [e.id, e.entityTypeId]),
  );
  return new Set(
    project.entities
      .filter(
        (e) =>
          rules.has(e.entityTypeId) &&
          (!options.filters?.entityTypes?.length ||
            options.filters.entityTypes.includes(e.entityTypeId) ||
            (project.recognitionVersion &&
              options.filters.entityTypes.includes(ownerTypes.get(e.ownerId)))),
      )
      .map((e) => e.id),
  );
}
export function bindIfcEvidence(b, models, owners, options) {
  const attributes = requestedTargets(b.project, options, "attribute");
  const components = new Set(
    b.project.entities.filter((e) => e.level === "component").map((e) => e.id),
  );
  for (const model of models) {
    for (const object of model.objects) {
      const sid = sdkSource(object);
      const owner = components.has(sid) ? sid : owners.get(sid);
      if (attributes.has(owner))
        emitIfcProperties(b, object, owner, model.schema, sid, address(object));
    }
  }
}
