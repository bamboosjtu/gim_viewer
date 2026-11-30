import type { ObjectNameEvidence } from "../../shared/contracts.js";
import { ENGINEERING_EVIDENCE_FIELDS } from "../recognitionFieldPolicy.js";
import type { SourceDocument } from "../sourceDocuments.js";
import type { SourceRecord } from "../sourceEvidence.js";

const objectKeys = new Set(
  [...ENGINEERING_EVIDENCE_FIELDS, "SYMBOLNAME", "NAME", "OBJECTNAME"].map(
    (key) => key.toUpperCase(),
  ),
);

/** Only attach object fields from documents associated with the occurrence. */
export function objectFields(doc: SourceDocument) {
  return doc.fields.filter((p) => objectKeys.has(p.keys[0].toUpperCase()));
}

export function updateSourceNames(row: SourceRecord): void {
  const names: ObjectNameEvidence[] = [];
  for (const [kind, labels] of [
    ["object", ["SYMBOLNAME"]],
    ["engineering", ["工程中名称", "PROJECTNAME"]],
    ["family", ["设备名称", "DEVICENAME"]],
    ["source", ["NAME", "OBJECTNAME", "PARTNAME"]],
  ] as const) {
    for (const p of row.properties)
      if (
        p.keys?.some((k) =>
          (labels as readonly string[]).includes(k.toUpperCase()),
        ) &&
        p.value.trim() &&
        !["-", "/", "-100", "软件自动生成"].includes(p.value.trim())
      ) {
        names.push({
          kind,
          value: p.value,
          evidenceId: JSON.stringify([row.id, p.path, p.line, p.keys]),
        });
      }
  }
  row.nameEvidence = names;
  row.name = names[0]?.value ?? "";
}

export function countReferenceKeys(fields: SourceDocument["fields"]) {
  const counts = new Map<string, number>();
  for (const field of fields) {
    const key = field.keys[0].toUpperCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

export function occurrenceEdgeKey(
  field: SourceDocument["fields"][number],
  counts: ReadonlyMap<string, number>,
) {
  const key = field.keys[0].toUpperCase();
  return (counts.get(key) ?? 0) > 1 ? key + "@line:" + field.line : key;
}
