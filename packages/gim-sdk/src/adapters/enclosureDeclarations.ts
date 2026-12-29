import type {
  EngineeringSourceGraph,
  CbmOccurrence,
  SourceDocument,
} from "../source/sourceGraph.js";
import type { IfcSourceMatch } from "../source/engineeringModel.js";
import type { SourceRecord, SourceProperty } from "../shared/sourceRecord.js";

const keep = (r: SourceRecord) => r;

// Some F4s declare the cabin on their own family, leaving only a generic
// proxy in IFC. Never distribute a shared F3 family to its descendants.
export function enclosureDeclarations(
  graph: EngineeringSourceGraph,
  matches: readonly IfcSourceMatch[],
  docs: ReadonlyMap<string, SourceDocument>,
  nodes: ReadonlyMap<string, CbmOccurrence>,
) {
  if (!matches.length || !graph.contextFamilies?.length) return keep;
  const families = new Map<string, readonly SourceProperty[]>();
  for (const { occurrenceId, path } of graph.contextFamilies) {
    if (!/^F4(?:SYSTEM)?$/i.test(nodes.get(occurrenceId)?.entityName ?? ""))
      continue;
    const fields = docs.get(path)?.fields;
    if (
      !fields?.some(
        (f) =>
          /^TYPE$/i.test(f.keys[0]) &&
          /^(?:PrefabricatedCabin|[HL]VSwitchCabinet|SecondaryCabinet)$/i.test(
            f.value.trim(),
          ),
      )
    )
      continue;
    const types = fields.filter((f) => /^TYPE$/i.test(f.keys[0]));
    families.set(
      occurrenceId,
      families.has(occurrenceId) || types.length !== 1 ? [] : types,
    );
  }
  if (!families.size) return keep;
  const fields = new Map<string, readonly SourceProperty[]>();
  const seen = new Set<string>();
  for (const match of matches) {
    for (const id of match.ifcSourceIds) {
      if (seen.has(id)) {
        fields.delete(id);
        continue;
      }
      seen.add(id);
      const values = families.get(match.cbmOccurrenceId);
      if (
        values?.length &&
        match.status === "confirmed" &&
        match.ifcSourceIds.length === 1 &&
        !match.devSourceIds.length
      )
        fields.set(id, values);
    }
  }
  return (record: SourceRecord) => {
    const type = fields.get(record.id);
    return type &&
      record.source_type.toUpperCase() === "IFCBUILDINGELEMENTPROXY"
      ? { ...record, properties: [...record.properties, ...type] }
      : record;
  };
}
