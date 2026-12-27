import type { PointLineModFile } from "@gim/gim-primitives/geometry/ir.js";
import type { Coordinate } from "./domain.js";

/** A discontinuity after a broken edge must start a new path even if IDs repeat. */
export function geographicPaths(doc: PointLineModFile) {
  const paths: Array<{ lineIndex: number; points: Coordinate[] }> = [],
    used = new Set<number>();
  if (doc.space !== "geographic") return paths;
  const coords = new Map(
    doc.points.map((p) => [p.id, [p.lon, p.lat, p.alt] as Coordinate]),
  );
  let last = -1;
  for (const { lineIndex, segmentIndex, fromId, toId } of doc.edges) {
    const a = coords.get(fromId),
      b = coords.get(toId);
    if (!a || !b) continue;
    const prev = paths[paths.length - 1];
    if (
      !prev ||
      prev.lineIndex !== lineIndex ||
      segmentIndex !== last + 1 ||
      prev.points[prev.points.length - 1] !== a
    )
      paths.push({ lineIndex, points: [a, b] });
    else prev.points.push(b);
    last = segmentIndex;
    used.add(fromId);
    used.add(toId);
  }
  for (const p of doc.points)
    if (!used.has(p.id))
      paths.push({ lineIndex: -1, points: [[p.lon, p.lat, p.alt]] });
  return paths;
}
