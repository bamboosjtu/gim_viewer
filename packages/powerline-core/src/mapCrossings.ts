import type { GimGraphNode } from "./gimGraphTypes.js";
import type { LineAttributeIndex } from "./lineAttributeTypes.js";
import { getFileNameLower, normalizeGimPath } from "./linePathNormalize.js";
import { classifyCrossing } from "./crossingClassification.js";
import type { CrossMarker } from "./lineMapData.js";

function buildCrossFamResolver(attrs?: LineAttributeIndex) {
  const byPath = new Map(
    [...(attrs?.famBySourcePath ?? [])].map(([path, rows]) => [
      normalizeGimPath(path).toLowerCase(),
      rows,
    ]),
  );
  const byName = new Map<string, string[]>();
  for (const path of byPath.keys()) {
    const name = getFileNameLower(path);
    const paths = byName.get(name) ?? [];
    paths.push(path);
    byName.set(name, paths);
  }
  return (node: GimGraphNode) =>
    node.refs.famFiles.flatMap((ref) => {
      const path = normalizeGimPath(ref).toLowerCase();
      const folder = normalizeGimPath(node.path)
        .split("/")
        .slice(0, -1)
        .join("/")
        .toLowerCase();
      const sibling = !path.includes("/")
        ? byPath.get(`${folder}/${path}`)
        : undefined;
      const candidates = byName.get(getFileNameLower(path));
      const rows =
        sibling ??
        byPath.get(path) ??
        (!path.includes("/") && candidates?.length === 1
          ? byPath.get(candidates[0])
          : undefined);
      return [...(rows ?? [])].flatMap(([key, records]) =>
        records.map((row) => ({
          key,
          label: row.display_key,
          value: row.prop_value,
          source: row.source_path,
        })),
      );
    });
}

function collectDescendants(
  node: GimGraphNode,
  predicate: (child: GimGraphNode) => boolean,
): GimGraphNode[] {
  const result: GimGraphNode[] = [];
  const seen = new Set<string>();
  const walk = (current: GimGraphNode): void => {
    for (const child of current.children) {
      if (seen.has(child.path)) continue;
      seen.add(child.path);
      if (predicate(child)) result.push(child);
      walk(child);
    }
  };
  walk(node);
  return result;
}

export function identifyMapCrossings(
  markers: CrossMarker[],
  attrs?: LineAttributeIndex,
) {
  if (!markers.length) return;
  const resolve = buildCrossFamResolver(attrs);
  for (const marker of markers) {
    marker.members = collectDescendants(
      marker.nodeRef,
      (n) => n.entityName === "CROSS",
    ).map((node) => ({
      node,
      classification: classifyCrossing(resolve(node)),
    }));
  }
}
