import { presenceTargetTypes } from "@gim/validate-core";
import { createIfcModelId } from "@gim/gim-sdk/source";
import { decodeIfcText } from "@gim/gim-sdk/parser";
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
      const model = readModel(b, id, path, bytes);
      models.push(model);
      for (const o of model.objects) objects.push(o);
      for (const n of model.nodes ?? []) nodes.push(n);
      recordModelCoverage(b, model, id, path);
      recordRepresentations(b, model.representationEvidence, id, path);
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

function recordRepresentations(b, evidence, id, path) {
  if (!evidence) return;
  if (evidence.nonMesh) {
    const plan = evidence.nonMesh === "plan-annotations";
    b.diagnostic(
      plan ? "ifc-plan-annotations" : "ifc-spatial-only",
      plan
        ? "仅发现二维平面标注（" +
            evidence.annotations +
            " 项），未声明三维形体"
        : "具有空间层级，未声明三维形体",
      undefined,
      [b.locate(id, path, { kind: "file" })],
      [],
      "info",
    );
  }
  for (const { owner, target } of evidence.missing)
    b.diagnostic(
      "ifc-missing-representation",
      "#" + owner + " 的 Representation 指向不存在的 #" + target,
      undefined,
      [
        b.locate(id, path, {
          kind: "record",
          recordId: owner,
          field: "Representation",
        }),
      ],
    );
}

function requestedTargets(project, entityTypes) {
  const rules = presenceTargetTypes(
    project.context.defaults?.stage ?? "preliminary",
  );
  const ownerTypes = entityTypes?.length
    ? new Map(project.entities.map((e) => [e.id, e.entityTypeId]))
    : null;
  return new Set(
    project.entities
      .filter(
        (e) =>
          rules.has(e.entityTypeId) &&
          (!ownerTypes ||
            entityTypes.includes(e.entityTypeId) ||
            entityTypes.includes(ownerTypes.get(e.ownerId))),
      )
      .map((e) => e.id),
  );
}
export function bindIfcEvidence(b, models, owners, entityTypes) {
  const attributes = requestedTargets(b.project, entityTypes);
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

function recordModelCoverage(b, model, id, path) {
  const scope = b.scope(
    id,
    path,
    "ifc-identity",
    "complete",
    model.diagnostics.length || !model.objectEnumerationComplete
      ? "partial"
      : "ok",
    undefined,
    { modelId: id, capability: "ifc-identity", schema: model.schema },
  );
  scope.collectionRequired =
    !!model.diagnostics.length || !model.objectEnumerationComplete;
  if (!model.objectEnumerationComplete)
    b.diagnostic("ifc-enumeration-incomplete", "IFC 对象读取不完整", scope);
  for (const issue of model.diagnostics)
    b.diagnostic(issue.code, issue.code + " #" + issue.expressId, scope, [
      b.locate(id, path, { kind: "record", recordId: issue.expressId }),
    ]);
}

function readModel(b, id, path, bytes) {
  const { text, encoding } = decodeIfcText(bytes);
  if (encoding === "gb18030")
    b.diagnostic(
      "ifc-encoding-fallback",
      "UTF-8 解码失败，已使用 GB18030 读取 IFC",
      undefined,
      [b.locate(id, path, { kind: "file" })],
      [],
      "info",
    );
  return readIfcMetadata(text, path);
}
