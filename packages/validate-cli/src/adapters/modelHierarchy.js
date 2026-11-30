import { basename, extname } from "node:path";
import { createHash } from "node:crypto";

const id = (kind, source) =>
  createHash("sha256")
    .update(kind + "\0" + source)
    .digest("base64url");
function label(path, hint, fallback) {
  const name = hint?.trim();
  if (name && !/^[\da-f-]{24,}$/i.test(name)) return name;
  const leaf = basename(path, extname(path));
  return /^[\da-f-]{24,}$/i.test(leaf) ? fallback : leaf || fallback;
}
const cbmLevels = {
  F1SYSTEM: "工程系统",
  F2SYSTEM: "专业",
  F3SYSTEM: "系统",
  F4SYSTEM: "设备组",
  DEVICE: "设备",
  PARTINDEX: "部件",
};
function add(map, key, value) {
  const values = map.get(key) ?? new Set();
  values.add(value);
  map.set(key, values);
}

export function substationHierarchy({ graph, spatialNodes, ifcRecords }) {
  const nodes = new Map(),
    bySource = new Map();
  const docs = new Map(graph.documents.map((d) => [d.path, d]));
  for (const cbm of graph.cbmOccurrences) {
    const doc = docs.get(cbm.documentPath);
    const field = doc?.fields.find((f) =>
      /^(?:NAME|SYSTEMNAME\d*|PARTNAME)$/i.test(f.keys[0]),
    );
    const nodeId = id("cbm", cbm.id);
    nodes.set(nodeId, {
      id: nodeId,
      label: label(
        cbm.documentPath,
        field?.value,
        cbmLevels[cbm.entityName?.toUpperCase()] ?? "GIM 结构",
      ),
      parentIds: cbm.parentId ? [id("cbm", cbm.parentId)] : [],
    });
    add(bySource, cbm.id, nodeId);
  }
  for (const r of graph.records) {
    const root = id("cbm", r.devOccurrence.cbmOccurrenceId);
    add(bySource, r.id, root);
  }
  for (const r of graph.attributeRecords ?? []) {
    for (const parent of r.context)
      if (nodes.has(id("cbm", parent))) add(bySource, r.id, id("cbm", parent));
  }
  appendIfcHierarchy(nodes, bySource, spatialNodes, ifcRecords);
  return { nodes, bySource };
}

function appendIfcHierarchy(nodes, bySource, spatialNodes, ifcRecords) {
  const spaces = new Set(spatialNodes.map((n) => n.key));
  function fileNode(path) {
    const nodeId = id("ifc-file", path);
    if (!nodes.has(nodeId))
      nodes.set(nodeId, {
        id: nodeId,
        label: label(path, undefined, "IFC 模型"),
        parentIds: [],
      });
    return nodeId;
  }
  const nonLeaf = new Map(
    spatialNodes.filter((n) => n.parentKey).map((n) => [n.key, n.parentKey]),
  );
  for (const node of spatialNodes) {
    const nodeId = id("ifc-space", node.key);
    nodes.set(nodeId, {
      id: nodeId,
      label: label(node.sourcePath, node.longName || node.name, node.ifcType),
      parentIds: [
        spaces.has(node.parentKey)
          ? id("ifc-space", node.parentKey)
          : fileNode(node.sourcePath),
      ],
    });
  }
  for (const r of ifcRecords) {
    const context = new Set(r.context.filter((k) => spaces.has(k)));
    for (const k of context) {
      const parent = nonLeaf.get(k);
      if (parent) context.delete(parent);
    }
    if (!context.size) add(bySource, r.id, fileNode(r.sources[0]));
    for (const k of context) add(bySource, r.id, id("ifc-space", k));
  }
}

export function lineHierarchy(graph) {
  const nodes = new Map(),
    bySource = new Map(),
    parents = new Map();
  const reachable = new Set(graph.nodes.map((n) => n.path));
  for (const node of graph.nodes) {
    for (const child of node.children)
      if (reachable.has(child.path)) add(parents, child.path, node.path);
  }
  for (const node of graph.nodes) {
    const key = id("line-cbm", node.path);
    const parentIds = [...(parents.get(node.path) ?? [])].map((p) =>
      id("line-cbm", p),
    );
    nodes.set(key, {
      id: key,
      label: label(
        node.path,
        node.rawProps.NAME || node.classifyName || node.name,
        cbmLevels[node.entityName?.toUpperCase()] ?? "线路结构",
      ),
      parentIds: node.path === graph.root.path ? [] : parentIds,
    });
    for (const ref of [
      node.path,
      ...node.refs.devFiles,
      ...node.refs.wireFiles,
    ])
      add(bySource, ref, key);
  }
  return { nodes, bySource };
}

export function usedHierarchy(project, entities) {
  const nodes = project.modelHierarchy?.nodes;
  if (!nodes) return undefined;
  const used = new Set(entities.flatMap((e) => e.identity.modelGroupIds ?? []));
  for (const id of used)
    for (const parent of nodes.get(id)?.parentIds ?? []) used.add(parent);
  return [...nodes.values()].filter((n) => used.has(n.id));
}
