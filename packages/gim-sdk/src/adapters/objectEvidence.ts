import type { ObjectEvidence, EvidenceValue } from "../semantic/types.js";
import type { EngineeringSourceGraph } from "../source/sourceGraph.js";
import { adaptSourceEvidence, type SourceRecord } from "./recognizeSource.js";
import { collectSourceComposition } from "../source/sourceComposition.js";
import { completeNeutralAssemblies } from "../semantic/recognition/neutralAssemblyResolver.js";
import { readSourceTypeObservation } from "./sourceTypeDeclarations.js";
import type { IfcSourceMatch } from "../source/engineeringModel.js";
import { enclosureDeclarations } from "./enclosureDeclarations.js";

/** Organizational labels are retained for audit, separately from object-owned
 * designations. The domain must never use them to establish identity or hosts. */
export function engineeringObjectEvidence(
  graph: EngineeringSourceGraph,
  records: readonly SourceRecord[],
  matches: readonly IfcSourceMatch[] = [],
): ObjectEvidence[] {
  const nodes = new Map(graph.cbmOccurrences.map((node) => [node.id, node])),
    docs = new Map(graph.documents.map((doc) => [doc.path, doc]));
  const cached = new Map<string, EvidenceValue[]>();
  function units(key: string): EvidenceValue[] {
    const old = cached.get(key);
    if (old) return old;
    const node = nodes.get(key);
    if (!node) return [];
    const values = [
      ...(node.parentId ? units(node.parentId) : []),
      ...(docs.get(node.documentPath)?.fields ?? [])
        .filter(
          (field) =>
            /^(?:SYSTEMNAME\d+|NAME|PARTNAME)$/i.test(field.keys[0]) &&
            /主变|变压器系统/.test(field.value),
        )
        .map((field) => ({
          value: field.value,
          evidenceId: `${node.documentPath}:${field.line}`,
        })),
    ];
    cached.set(key, values);
    return values;
  }
  const composition = collectSourceComposition(graph, records);
  const enrich = enclosureDeclarations(graph, matches, docs, nodes);
  const declaredParts = new Set<string>();
  for (const alias of graph.aliases) {
    if (
      alias.status === "confirmed" &&
      alias.candidates.length === 1 &&
      nodes.get(alias.sourceId)?.entityName?.toUpperCase() === "PARTINDEX"
    )
      declaredParts.add(alias.candidates[0]);
  }
  const familyPending = new Set(
    (graph.familyAssignments ?? [])
      .filter(({ path }) => {
        const doc = docs.get(path);
        return !doc || !doc.attributeStatus;
      })
      .map(({ sourceId }) => sourceId),
  );
  const familyRefMissing = new Set(
    graph.references
      .filter(
        (ref) =>
          ref.status !== "resolved" &&
          /^(?:BASEFAM|FAMILYFILE)/i.test(ref.field),
      )
      .map((ref) => ref.owner),
  );
  const neutralAssemblies = completeNeutralAssemblies(
    records.map(readSourceTypeObservation),
  );
  return records.map((record) => {
    const complete =
      !familyPending.has(record.id) &&
      !record.sources.some((path) => familyRefMissing.has(path));
    const evidence = adaptSourceEvidence(enrich(record), {
        sourceTypesComplete: complete,
        completeNeutralAssembly: neutralAssemblies.has(record.id),
      }),
      edges = composition.get(record.id);
    return {
      ...evidence,
      ...(declaredParts.has(record.id) ? { declaredPart: true } : {}),
      composition: edges,
      inheritedContextDesignations: record.context.flatMap(units),
    };
  });
}
