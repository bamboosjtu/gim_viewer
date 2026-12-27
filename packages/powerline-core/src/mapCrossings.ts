import type { GimGraphNode } from "./gimGraphTypes.js";
import type { LineAttributeIndex } from "./lineAttributeTypes.js";
import { nodeAttributeFiles } from "./lineSourceBindings.js";
import { normalizeGimPath } from "./linePathNormalize.js";
import { classifyCrossing } from "./crossingClassification.js";
import type { CrossMarker } from "./lineMapData.js";

function buildCrossFamResolver(attrs?: LineAttributeIndex) {
  const byPath = new Map(
    [...(attrs?.famBySourcePath ?? [])].map(([path, rows]) => [
      normalizeGimPath(path).toLowerCase(),
      rows,
    ]),
  );
  return (node: GimGraphNode) =>
    nodeAttributeFiles(node).families.flatMap(({ path }) => {
      const rows = byPath.get(normalizeGimPath(path).toLowerCase());
      return [...(rows ?? [])].flatMap(([key, records]) =>
        records.map((row) => ({
          key,
          raw: "raw_line" in row ? String(row.raw_line ?? key) : key,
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
