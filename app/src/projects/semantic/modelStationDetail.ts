import {
  engineeringSourceRecords,
  type EngineeringSources,
  type SourceRecord,
} from "@gim/gim-sdk/source";
import type {
  EngineeringSnapshot,
  EngineeringEntity,
} from "@gim/gim-sdk/semantic";
import {
  catalogLocation,
  type EngineeringNavigationData,
} from "@gim/gim-sdk/projection";
import type { Detail, MobileModelInput, View } from "./modelTypes";
import { checkModelSignal, type NavNode } from "./modelQuery";

function recordFields(record: SourceRecord): Detail["fields"] {
  return record.properties.map((p) => ({
    label:
      p.keys?.find((key) => /[\u3400-\u9fff]/u.test(key)) ??
      p.key ??
      p.keys?.[0] ??
      "来源值",
    value: p.value,
    path: p.path ?? p.source ?? record.source,
    line: p.line,
  }));
}

export function stationInspector(
  input: MobileModelInput,
  source: EngineeringSources,
  snapshot: EngineeringSnapshot,
  nav: EngineeringNavigationData,
) {
  const { records, entities, documents, memberships, pathsOf } = stationIndices(
    source,
    snapshot,
  );
  return (view: View, node: NavNode): Detail => {
    checkModelSignal(input.signal);
    const result: Detail = {
      title: node.title,
      fields: [],
      links: [],
      sources: [],
    };
    const entity = node.targetId && entities.get(node.targetId);
    const record = node.sourceId && records.get(node.sourceId);
    if (entity) {
      attachEntity(result, entity, records, pathsOf, nav);
    } else if (record) {
      result.fields = recordFields(record);
      result.sources = Array.from(new Set(pathsOf(record)));
      const owner = memberships.get(record.id)?.ownerId;
      const key = owner && nav.inventory?.rowsByEntity.get(owner)?.[0];
      if (key && owner)
        result.links.push({
          title: entities.get(owner)?.name ?? "所属实体",
          key,
          view: "inventory",
        });
      if (record.ifcOccurrence)
        result.fields.unshift({
          label: "Express ID",
          value: String(record.ifcOccurrence.expressId),
          path: record.source,
        });
    } else if (node.documentPath) {
      result.sources = [node.documentPath];
      result.fields =
        documents.get(node.documentPath)?.fields.map((f) => ({
          label: f.keys[0],
          value: f.value,
          path: f.path,
          line: f.line,
        })) ?? [];
    } else if (view !== "source") {
      result.fields.push({
        label: "实体数",
        value: String(node.entityCount ?? 0),
      });
    }
    return result;
  };
}

function stationIndices(
  source: EngineeringSources,
  snapshot: EngineeringSnapshot,
) {
  const records = new Map(
    engineeringSourceRecords(source.graph, source.ifcRecords).map((r) => [
      r.id,
      r,
    ]),
  );
  const entities = new Map(snapshot.entities.map((e) => [e.id, e]));
  const documents = new Map(source.graph.documents.map((d) => [d.path, d]));
  const memberships = new Map(snapshot.memberships.map((m) => [m.sourceId, m]));
  const familyPaths = new Map<string, string[]>();
  for (const { sourceId, path } of source.graph.familyAssignments ?? []) {
    const current = familyPaths.get(sourceId) ?? [];
    current.push(path);
    familyPaths.set(sourceId, current);
  }
  const pathsOf = (r: SourceRecord) =>
    [r.source, ...r.sources, ...(familyPaths.get(r.id) ?? [])].filter(Boolean);
  return { records, entities, documents, memberships, pathsOf };
}

function attachEntity(
  result: Detail,
  entity: EngineeringEntity,
  records: Map<string, SourceRecord>,
  pathsOf: (r: SourceRecord) => string[],
  nav: EngineeringNavigationData,
) {
  const location = catalogLocation(entity),
    paths = new Set<string>();
  result.fields.push({
    label: "分类",
    value: location.category + " / " + location.label,
  });
  for (const sourceId of entity.sourceIds) {
    const r = records.get(sourceId),
      key = nav.sourceRows.get(sourceId);
    if (!r) continue;
    for (const path of pathsOf(r)) paths.add(path);
    if (key)
      result.links.push({
        title: nav.sourceNodes.get(key)?.title || r.name || r.source_type,
        key,
        view: "source",
      });
    // Whole properties originate at its assembly root. Members retain their
    // own parameters and can be opened via the exact source row.
    if (
      r.devOccurrence?.rootSourceId === r.id ||
      entity.sourceIds.length === 1
    ) {
      for (const field of recordFields(r)) result.fields.push(field);
    }
  }
  result.sources = Array.from(paths);
}
