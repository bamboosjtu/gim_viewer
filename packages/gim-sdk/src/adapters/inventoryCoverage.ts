import type { EngineeringSourceGraph } from "../source/sourceGraph.js";
import type { SourceDocument } from "../source/sourceDocuments.js";

type Gap = {
  path: string;
  field: string;
  reason: string;
  count?: number;
  value?: string;
  candidates?: string[];
};

// Only the explicit inventory handoff pays for checking declared slots. Never
// iterate up to an untrusted count or synthesize missing child occurrences.
function checkSlots(doc: SourceDocument, base: string, gaps: Gap[]) {
  const field = base + "S.NUM";
  const declarations = doc.fields.filter(
    (f) => f.keys[0].toUpperCase() === field,
  );
  if (!declarations.length) return;
  const value = declarations[0].value.trim();
  const total = Number(value);
  if (
    declarations.length !== 1 ||
    !/^\d+$/.test(value) ||
    !Number.isSafeInteger(total)
  ) {
    gaps.push({ path: doc.path, field, reason: "invalid-count" });
    return;
  }
  const slots = new Set<number>();
  let invalid = 0;
  for (const f of doc.fields) {
    const key = f.keys[0].toUpperCase();
    if (!key.startsWith(base)) continue;
    const suffix = key.slice(base.length);
    if (!/^\d+$/.test(suffix)) continue;
    const n = Number(suffix);
    if (n >= total || slots.has(n) || !f.value.trim()) invalid++;
    else slots.add(n);
  }
  if (slots.size < total)
    gaps.push({
      path: doc.path,
      field,
      reason: "missing-slot",
      count: total - slots.size,
    });
  if (invalid)
    gaps.push({
      path: doc.path,
      field,
      reason: "invalid-slot",
      count: invalid,
    });
}

export function inventoryGaps(graph: EngineeringSourceGraph) {
  const gaps: Gap[] = [];
  for (const doc of graph.documents) {
    if (!/\.cbm$/i.test(doc.path)) continue;
    checkSlots(doc, "SUBSYSTEM", gaps);
    checkSlots(doc, "SUBDEVICE", gaps);
  }
  for (const ref of graph.references) {
    if (
      ref.status !== "resolved" &&
      /\.(?:cbm|dev|ifc|fam)\$?$/i.test(ref.value)
    )
      gaps.push({
        path: ref.owner,
        field: ref.field,
        reason: ref.status + "-reference",
        value: ref.value,
        candidates: ref.candidates,
      });
  }
  const paths = new Map(
    graph.cbmOccurrences.map((c) => [c.id, c.documentPath]),
  );
  for (const alias of graph.aliases) {
    const path = paths.get(alias.sourceId);
    if (path && alias.status === "ambiguous")
      gaps.push({
        path,
        field: "OBJECTMODELPOINTER",
        reason: "ambiguous-component",
      });
  }
  return gaps;
}
