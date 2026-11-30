import type { GimGraph, GimGraphNode } from "./gimGraphTypes.js";
import type { LineMapData } from "./lineMapData.js";
import { lineSourceId } from "./entityIdentity.js";

/** Preserve the Viewer map's decisions, including addressable objects without coordinates. */
export function lineInventory(graph: GimGraph, map: LineMapData) {
  const entities = [];
  const { families, blockedSources, item } = lineSources();
  for (const t of map.towers)
    entities.push(
      item("tower", t.nodeRef, t.towerNumber || t.nodeRef.name, "line:TOWER"),
    );
  for (const w of map.wires)
    entities.push(
      item(
        "wire",
        w.nodeRef,
        w.nodeRef.name,
        w.wireType && w.wireType !== "UNKNOWN" ? "line:" + w.wireType : null,
      ),
    );
  const crossings = new Map<string, ReturnType<typeof item>>();
  for (const c of map.crosses) {
    if (!c.members?.length)
      crossings.set(
        c.nodeRef.path,
        item("cross", c.nodeRef, c.name ?? c.nodeRef.name, null),
      );
    for (const { node, classification } of c.members ?? []) {
      if (crossings.has(node.path)) continue;
      const type =
        classification.status === "identified"
          ? "line:annex:" + classification.label
          : null;
      crossings.set(
        node.path,
        item("cross", node, classification.name ?? classification.label, type),
      );
    }
  }
  entities.push(...crossings.values());
  for (const path of map.unresolved.towers) {
    const n = graph.nodesByPath.get(path);
    if (n) entities.push(item("tower", n, n.name, "line:TOWER"));
  }
  for (const path of map.unresolved.wires) {
    const n = graph.nodesByPath.get(path);
    if (n) entities.push(item("wire", n, n.name, null));
  }
  const hierarchy = {
    root: { path: graph.root?.path },
    nodes: [...graph.nodesByPath.values()].map((n) => ({
      path: n.path,
      name: n.name,
      classifyName: n.classifyName,
      entityName: n.entityName,
      rawProps: { NAME: n.rawProps.NAME },
      children: n.children.map((c) => ({ path: c.path })),
      refs: { devFiles: n.refs.devFiles, wireFiles: n.refs.wireFiles },
    })),
  };
  return {
    hierarchy,
    recognitionVersion: "line-map-v1",
    entities,
    families,
    blockedSources,
    complete: true,
    ownership: entities.map((e) => [e.sourceIds[0], e.id] as const),
    pending: [],
    ifcPaths: [],
  };
}

function lineSources() {
  const families: { sourceId: string; path: string }[] = [];
  const blockedSources: string[] = [];
  function item(
    kind: "tower" | "wire" | "cross",
    node: GimGraphNode,
    name: string,
    type: string | null,
  ) {
    const id = lineSourceId(kind, node.path);
    for (const path of node.refs.famFiles)
      families.push({ sourceId: node.path, path });
    if (
      node.refs.unresolvedFiles?.some((p) => /\.fam$/i.test(p)) ||
      node.sourceDiagnostics?.length
    )
      blockedSources.push(node.path);
    return {
      id,
      name,
      entityTypeId: type,
      level: "instance",
      sourceIds: [node.path],
      ownerId: null,
      parentId: null,
    };
  }
  return { families, blockedSources, item };
}
