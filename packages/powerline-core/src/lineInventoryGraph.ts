import type { GimGraph, GimGraphNode } from "./gimGraphTypes.js";

export const lineInventoryVersion = "line-source-v1";
export type LineInventoryGraph = Pick<GimGraph, "root" | "nodesByPath"> & {
  filesByType: Pick<GimGraph["filesByType"], "cbm">;
};

/** Keep shared children in a flat table during desktop-to-CLI transfer. */
export function lineInventoryHandoff(graph: LineInventoryGraph) {
  return {
    recognitionVersion: lineInventoryVersion,
    sourceGraph: {
      rootPath: graph.root?.path ?? null,
      nodes: Array.from(
        graph.nodesByPath.values(),
        ({ children, ...node }) => ({
          ...node,
          children: children.map((child) => child.path),
        }),
      ),
    },
  };
}

export function restoreLineInventoryGraph(
  source: ReturnType<typeof lineInventoryHandoff>["sourceGraph"],
  cbmPaths: string[],
): LineInventoryGraph {
  const nodesByPath = new Map<string, GimGraphNode>();
  for (const row of source.nodes) {
    if (nodesByPath.has(row.path)) throw Error("线路清单含有重复的 CBM 路径");
    nodesByPath.set(row.path, { ...row, children: [] });
  }
  function node(path: string) {
    const value = nodesByPath.get(path);
    if (!value) throw Error("线路清单缺少已声明的 CBM 节点");
    return value;
  }
  for (const row of source.nodes)
    node(row.path).children = row.children.map(node);
  return {
    root: source.rootPath === null ? null : node(source.rootPath),
    nodesByPath,
    filesByType: { cbm: cbmPaths },
  };
}
