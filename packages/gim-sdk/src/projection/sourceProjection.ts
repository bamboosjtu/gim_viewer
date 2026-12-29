import { engineeringSourceRecords } from "../shared/sourceRecordSelectors.js";
import type { SourceRecord } from "../shared/sourceRecord.js";
import type { EngineeringSources } from "../source/buildSources.js";
import {
  cbmTitle,
  contextTitles,
  distinguishSystems,
  sourceDocumentTitle,
  sourceRecordTitle,
} from "./sourceTitles.js";
import type { SourceDocument } from "../source/sourceDocuments.js";

export const SOURCE_TREE_TEMPLATE_VERSION = "engineering-source-tree-v1";
export interface EngineeringSourceNode {
  key: string;
  title: string;
  kind: "group" | "cbm" | "record" | "ifc-file" | "spatial";
  parent?: string;
  children: string[];
  sourceId?: string;
  documentPath?: string;
  /** GIM F1/F2/F3/F4 or PARTINDEX for the source view; never an entity level. */
  fLevel?: string;
}
const recordKey = (id: string) => `source:record:${id}`;
const cbmKey = (id: string) => `source:cbm:${id}`;
const ifcKey = (path: string) => `source:ifc:${path}`;
const spatialKey = (key: string) => `source:spatial:${key}`;

/** Faithful source organization; independent of business composition and inventory. */
export function projectEngineeringSource(sources: EngineeringSources) {
  const spatialNodes = new Map(sources.spatialNodes.map((n) => [n.key, n]));
  const records = new Map(
    engineeringSourceRecords(sources.graph, sources.ifcRecords).map(
      (record) => [record.id, record],
    ),
  );
  const sourceNodes = new Map<string, EngineeringSourceNode>(),
    sourceRoot = "source:project",
    sourceRows = new Map<string, string>();
  function add(node: EngineeringSourceNode) {
    sourceNodes.set(node.key, node);
  }
  add({
    key: sourceRoot,
    title: "GIM 来源（DEV / IFC）",
    kind: "group",
    children: [],
  });
  add({
    key: "source:cbm",
    title: "DEV 轨道（F1 / F2 / F3 / F4）",
    kind: "group",
    parent: sourceRoot,
    children: [],
  });
  add({
    key: "source:ifc",
    title: "IFC 轨道（逐文件）",
    kind: "group",
    parent: sourceRoot,
    children: [],
  });
  const slots = addContexts(sources, records, add);
  for (const path of sources.graph.ifcPaths)
    add({
      key: ifcKey(path),
      title: sourceDocumentTitle(undefined, path).replace(
        /^未命名来源/,
        "IFC 模型",
      ),
      documentPath: path,
      kind: "ifc-file",
      parent: "source:ifc",
      children: [],
    });
  const spatial = { nodes: sources.spatialNodes, nodeByKey: spatialNodes };
  for (const node of spatial?.nodes ?? [])
    add({
      key: spatialKey(node.key),
      title: node.name || node.ifcType,
      kind: "spatial",
      documentPath: node.sourcePath,
      parent:
        node.parentKey && spatial?.nodeByKey.has(node.parentKey)
          ? spatialKey(node.parentKey)
          : ifcKey(node.sourcePath),
      children: [],
    });
  for (const source of records.values()) {
    const key = recordKey(source.id);
    const containers = source.context.filter((key) =>
      spatial?.nodeByKey.has(key),
    );
    const parent =
      source.parent && records.has(source.parent)
        ? recordKey(source.parent)
        : source.attributeOnly && source.attributeContextId
          ? cbmKey(source.attributeContextId)
          : source.track === "dev" && source.devOccurrence
            ? cbmKey(source.devOccurrence.cbmOccurrenceId)
            : source.track === "ifc"
              ? containers.length
                ? spatialKey(containers[0])
                : ifcKey(source.sources[0])
              : "source:cbm";
    add({
      key,
      title:
        sourceRecordTitle(source) +
        (source.attributeOnly ? "（仅属性引用）" : ""),
      kind: "record",
      sourceId: source.id,
      documentPath: source.source,
      parent,
      children: [],
    });
    sourceRows.set(source.id, key);
    if (!source.parent)
      for (const container of containers.slice(1))
        add({
          key: `${key}:spatial:${container}`,
          title: source.name || source.source_type,
          kind: "record",
          sourceId: source.id,
          documentPath: source.source,
          parent: spatialKey(container),
          children: [],
        });
  }
  attachSourceRows(sourceNodes, slots, records);
  const sourceSearch = [...sourceNodes.values()]
    .filter((node) => node.kind !== "group")
    .map((node) => ({
      key: node.key,
      title: node.title,
      subtitle: node.sourceId
        ? `${records.get(node.sourceId)?.source_type ?? ""} · ${node.documentPath}`
        : (node.documentPath ?? ""),
    }));
  return {
    version: SOURCE_TREE_TEMPLATE_VERSION,
    sourceNodes,
    sourceRoot,
    sourceRows,
    sourceSearch,
  };
}

function attachSourceRows(
  sourceNodes: Map<string, EngineeringSourceNode>,
  slots: Map<string, string>,
  records: Map<string, SourceRecord>,
) {
  for (const node of sourceNodes.values()) {
    if (!node.parent) continue;
    if (!sourceNodes.has(node.parent))
      node.parent =
        node.kind === "record" || node.kind === "spatial"
          ? "source:ifc"
          : "source:cbm";
    sourceNodes.get(node.parent)!.children.push(node.key);
  }
  // Compare only immediate siblings. Do not retain one title index per
  // parent or alter the source occurrence, parent link or lookup key.
  for (const parent of sourceNodes.values()) {
    if (parent.children.length < 2) continue;
    const titles = new Map<string, EngineeringSourceNode>();
    for (const key of parent.children) {
      const node = sourceNodes.get(key)!;
      if (node.kind !== "cbm" && node.kind !== "record") continue;
      const prior = titles.get(node.title);
      if (!prior) titles.set(node.title, node);
      else {
        if (prior.title === node.title) qualify(prior);
        qualify(node);
      }
    }
  }
  function qualify(node: EngineeringSourceNode) {
    const r = node.sourceId ? records.get(node.sourceId) : undefined;
    const step = r?.devOccurrence?.assemblyPath
      .split("/")
      .pop()
      ?.replace(/^sub:/, "");
    const slot = step || slots.get(node.key);
    const label = r?.ifcOccurrence
      ? "IFC #" + r.ifcOccurrence.expressId
      : slot && "来源 " + slot;
    if (label) node.title += " · " + label;
  }
}

function addContexts(
  sources: EngineeringSources,
  records: ReadonlyMap<string, SourceRecord>,
  add: (node: EngineeringSourceNode) => void,
) {
  const slots = new Map<string, string>();
  const docs = new Map(sources.graph.documents.map((doc) => [doc.path, doc]));
  const rootsByCbm = new Map(
    sources.graph.records
      .filter((record) => !record.parent && record.devOccurrence)
      .map((record) => [record.devOccurrence!.cbmOccurrenceId, record]),
  );
  for (const alias of sources.graph.aliases) {
    if (alias.status !== "confirmed" || alias.candidates.length !== 1) continue;
    const record = records.get(alias.candidates[0]);
    if (record) rootsByCbm.set(alias.sourceId, record);
  }
  for (const record of sources.graph.attributeRecords ?? [])
    if (record.attributeContextId)
      rootsByCbm.set(record.attributeContextId, record);
  const names = contextTitles(sources, docs, records);
  const systems = new Map<
    string,
    { node: EngineeringSourceNode; doc: SourceDocument }[]
  >();
  for (const node of sources.graph.cbmOccurrences) {
    const doc = docs.get(node.documentPath);
    const entityName =
      node.entityName ??
      doc?.fields.find((field) => /^ENTITYNAME$/i.test(field.keys[0]))?.value ??
      "";
    const level = sourceLevel(entityName);
    const raw = cbmTitle(
      doc,
      node.documentPath,
      level,
      names.get(node.id),
      rootsByCbm.get(node.id),
    );
    const title = level ? `${level} ${raw}` : raw;
    const entry: EngineeringSourceNode = {
      key: cbmKey(node.id),
      title,
      kind: "cbm",
      documentPath: node.documentPath,
      ...(level ? { fLevel: level } : {}),
      parent: node.parentId ? cbmKey(node.parentId) : "source:cbm",
      children: [],
    };
    add(entry);
    const slot = /^SUB(?:SYSTEM|DEVICE)(\d+)$/i.exec(node.viaField)?.[1];
    if (slot) slots.set(entry.key, slot);
    if (level === "F3" && doc) {
      const key = JSON.stringify([node.parentId, title]);
      const group = systems.get(key) ?? [];
      group.push({ node: entry, doc });
      systems.set(key, group);
    }
  }
  for (const group of systems.values()) distinguishSystems(group);
  return slots;
}

function sourceLevel(entityName: string) {
  return /^F[1-4](?:System)?$/i.test(entityName)
    ? entityName.slice(0, 2).toUpperCase()
    : entityName.toUpperCase() === "PARTINDEX"
      ? "PARTINDEX"
      : "";
}
