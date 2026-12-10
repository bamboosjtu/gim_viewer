import {
  BooleanGraph,
  DetailedBooleanEvaluation,
  booleanFailure,
  identityPlacement,
  interpretXmlModPrimitive,
  outlinePartThresholdMm,
  type BooleanOperation,
  type BooleanResult,
  type CompiledGeometrySource,
  type LocalGeometryObject,
  type GeometryTemplate,
  type SyncBooleanBackend,
  type GeometryLod,
} from "@gim/gim-sdk/geometry";
import type { RawXmlModDocument } from "@gim/gim-sdk/parser";

export type DevCompiledSource = CompiledGeometrySource & {
  colorMaxA?: number;
  paints?: ReadonlyMap<
    number,
    import("@gim/gim-primitives/geometry/stationPalette.js").StationPaint | null
  >;
  thresholds?: ReadonlyMap<string, number>;
};
function finish<T>(steps: Generator<void, T, void>): T {
  let value = steps.next();
  while (!value.done) value = steps.next();
  return value.value;
}
function operation(tag: string | undefined): BooleanOperation | undefined {
  switch (tag?.trim().toLowerCase()) {
    case "union":
      return "Union";
    case "difference":
      return "Difference";
    case "intersection":
      return "Intersection";
  }
}
type Leaves = Map<number | undefined, LocalGeometryObject>;
function outlineThresholds(doc: RawXmlModDocument, leaves: Leaves) {
  const thresholds = new Map<string, number>();
  for (const row of doc.entities) {
    const key = leaves.get(row.id)?.geometry?.templateKey;
    if (!key || !row.primitive) continue;
    const kind = interpretXmlModPrimitive(row.primitive).canonical?.kind;
    if (kind) {
      const mm = outlinePartThresholdMm(kind);
      if (mm) thresholds.set(key, mm);
    }
  }
  return thresholds;
}
function booleanGraph(doc: RawXmlModDocument) {
  return new BooleanGraph((id) => {
    const row = doc.entitiesById.get(id);
    if (!row) return;
    if (!row.operandIds) return { localToParent: row.transformMatrix };
    const attrs = row.primitive?.rawAttributes,
      op = operation(attrs?.Type ?? attrs?.TYPE);
    const [a, b] = row.operandIds;
    if (
      !op ||
      a === undefined ||
      b === undefined ||
      row.primitive?.diagnostics.some((d) => d.code === "conflicting-field")
    )
      return;
    return {
      localToParent: row.transformMatrix,
      operation: { op, entity1: a, entity2: b },
    };
  });
}
export function composeDevMod(
  doc: RawXmlModDocument,
  source: CompiledGeometrySource,
  lod: GeometryLod,
  createBackend?: () => SyncBooleanBackend,
): DevCompiledSource {
  const leaves = new Map(source.objects.map((o) => [o.entityId, o]));
  const thresholds = outlineThresholds(doc, leaves);
  if (!doc.entities.some((e) => e.operandIds)) return { ...source, thresholds };
  const graph = booleanGraph(doc);
  const templates = new Map(source.templates);
  const leaf = (id: number): BooleanResult => {
    const key = leaves.get(id)?.geometry?.templateKey,
      t = key && templates.get(key);
    return t && t.kind === "mesh"
      ? { status: "success", mesh: t.mesh, diagnostics: [] }
      : booleanFailure(id, "missing-operand");
  };
  const precise =
    lod === 2 && createBackend
      ? new DetailedBooleanEvaluation(
          graph,
          leaf,
          createBackend(),
          doc.sourcePath,
          "detailed",
        )
      : undefined;
  const objects = booleanObjects(
    source,
    doc,
    leaves,
    graph,
    precise,
    templates,
    lod,
  );
  return { ...source, objects, templates, thresholds };
}
function booleanObjects(
  source: CompiledGeometrySource,
  doc: RawXmlModDocument,
  leaves: Leaves,
  graph: BooleanGraph,
  precise: DetailedBooleanEvaluation | undefined,
  templates: Map<string, GeometryTemplate>,
  lod: GeometryLod,
) {
  const objects: LocalGeometryObject[] = [];
  for (const obj of source.objects) {
    const id = obj.entityId,
      row = id === undefined ? undefined : doc.entitiesById.get(id);
    if (id === undefined || !row?.operandIds || !row.visible) {
      objects.push(obj);
      continue;
    }
    const exact = precise && finish(precise.steps(id));
    if (exact?.status === "empty") {
      objects.push({ ...obj, availability: "empty", diagnostics: [] });
      continue;
    }
    if (exact?.status === "success") {
      const key = "boolean:" + id;
      templates.set(key, {
        kind: "mesh",
        mesh: exact.mesh,
        quality: "source-derived",
      });
      objects.push({
        ...obj,
        localToSource: identityPlacement,
        availability: "available",
        diagnostics: exact.diagnostics,
        geometry: {
          templateKey: key,
          quality: "source-derived",
          lod,
          sourceColor: row.color,
        },
      });
      continue;
    }
    const pieces = finish(
      graph.outline(
        id,
        (n) => !!leaves.get(n)?.geometry,
        () => {},
      ),
    );
    if (!pieces.length) {
      objects.push(obj);
      continue;
    }
    for (const part of pieces) {
      const operand = leaves.get(part.id)!;
      objects.push({
        ...obj,
        localToSource: part.matrix,
        range: operand.range,
        availability: exact ? "partial" : "available",
        diagnostics: exact?.diagnostics ?? [],
        geometry: {
          ...operand.geometry!,
          quality: "preview-only",
          sourceColor: row.color ?? operand.geometry?.sourceColor,
        },
      });
    }
  }
  return objects;
}
