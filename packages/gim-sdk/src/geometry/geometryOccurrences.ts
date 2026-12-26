import type { EngineeringSourceGraph } from "../source/sourceGraph.js";
import { CbmPlacements } from "./cbmPlacements.js";
import type { MatrixReadMode, MatrixEvidence } from "../parser/sourceMatrix.js";
import type { MatrixLayout } from "../parser/xmlModValues.js";

/** Physical placement input. Neither an engineering entity nor a UI node. */
export interface SourceGeometryOccurrence {
  id: string;
  sourceId: string;
  sourceContextId: string;
  devPath: string;
  name: string;
  /** Column-major, cumulative CBM source transform. Geometry placement applies
   * the existing millimetre/unit and source-axis conversion exactly once. */
  placementMatrix: number[];
}
export interface SourceGeometryOccurrenceCatalog {
  /** A traversal quota prevented inspection of one or more branches. */
  truncated?: true;
  /** Chosen CBM layout inherited by geometry documents without decisive local evidence. */
  matrixLayout?: MatrixLayout;
  matrixEvidence?: MatrixEvidence;
  occurrences: SourceGeometryOccurrence[];
  diagnostics: Array<{
    sourceContextId: string;
    documentPath: string;
    field?: string;
    lines?: number[];
    values?: string[];
    candidates?: string[];
    reason:
      | "invalid-source-matrix"
      | "invalid-cumulative-matrix"
      | "source-read-failed"
      | "depth-limit"
      | "occurrence-limit"
      | "source-cycle"
      | "missing-source-reference"
      | "ambiguous-source-reference";
  }>;
}
const identity = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** Real DEV roots were identified by actual assembly references in the source
 * adapter. F tags, role/classification and design depth do not select seeds. */
export function collectSourceGeometryOccurrences(
  graph: EngineeringSourceGraph,
  matrixMode?: MatrixReadMode,
): SourceGeometryOccurrenceCatalog {
  const nodes = new Map(graph.cbmOccurrences.map((node) => [node.id, node]));
  const docs = new Map(graph.documents.map((doc) => [doc.path, doc]));
  const matrices = new Map<string, number[]>(),
    active = new Set<string>();
  const diagnostics: SourceGeometryOccurrenceCatalog["diagnostics"] = [];
  const catalog: SourceGeometryOccurrenceCatalog = {
    occurrences: [],
    diagnostics,
  };
  const placements = new CbmPlacements(catalog, matrixMode);
  function placement(key: string): number[] {
    const cached = matrices.get(key);
    if (cached) return cached;
    const node = nodes.get(key);
    if (!node || active.has(key))
      throw Error("Invalid source occurrence graph for geometry placement");
    active.add(key);
    const parent = node.parentId ? placement(node.parentId) : identity();
    const result = placements.place(docs.get(node.documentPath), parent, key);
    active.delete(key);
    matrices.set(key, result);
    return result;
  }
  const occurrences = catalog.occurrences,
    seen = new Set<string>();
  for (const record of graph.records) {
    const address = record.devOccurrence;
    if (!address || address.rootSourceId !== record.id) continue;
    if (seen.has(record.id) || !nodes.has(address.cbmOccurrenceId))
      throw Error("Invalid physical source occurrence identity");
    seen.add(record.id);
    occurrences.push({
      id: record.id,
      sourceId: record.id,
      sourceContextId: address.cbmOccurrenceId,
      devPath: record.source,
      name: record.name,
      placementMatrix: placement(address.cbmOccurrenceId),
    });
  }
  let truncated = false;
  for (const diagnostic of graph.diagnostics) {
    if (
      diagnostic.kind !== "depth-limit" &&
      diagnostic.kind !== "occurrence-limit"
    )
      continue;
    truncated = true;
    diagnostics.push({
      sourceContextId: diagnostic.source,
      documentPath: diagnostic.documentPath ?? "",
      reason: diagnostic.kind,
    });
  }
  if (truncated) catalog.truncated = true;
  placements.finish();
  return catalog;
}

/** Source Z-up metres used by composition projection. */
export function sourceGeometryLocations(
  catalog: SourceGeometryOccurrenceCatalog,
) {
  return catalog.occurrences.flatMap(({ sourceId, placementMatrix }) => {
    const translation = placementMatrix.slice(12, 15);
    return translation.some((value) => value !== 0)
      ? [{ sourceId, position: translation.map((value) => value / 1000) }]
      : [];
  });
}
