import { rawDocument } from "../readers/declarations.js";
import { readFamily, recordFamily } from "./familyEvidence.js";
export function addFamily(builder, entityId, path, cache, section) {
  const raw = cache.getText(path);
  const groups = [...readFamily(raw).values()];
  recordFamily(
    builder,
    entityId,
    path,
    path,
    section,
    groups,
    raw != null,
    groups.length > 0 && groups.every((group) => group.complete),
  );
}
export async function fileEdges(
  reader,
  builder,
  entityId,
  path,
  keyPattern,
  pathPattern,
) {
  const doc = await rawDocument(reader, path),
    out = new Set();
  const scope = builder.scope(
    path,
    path,
    "references",
    "complete",
    "ok",
    entityId,
  );
  const slots = new Map();
  for (const field of doc.fields) {
    const key = field.keys[0];
    if (!keyPattern.test(key)) continue;
    const values = slots.get(key) ?? new Map();
    values.set(field.value, field.line);
    slots.set(key, values);
  }
  for (const [key, values] of slots) {
    for (const [raw, line] of values) {
      if (!pathPattern.test(raw)) continue;
      const candidates = reader.entryIndex.candidates(raw, path);
      const conflict = values.size > 1;
      builder.reference(
        path,
        path,
        key,
        raw,
        candidates,
        line,
        scope,
        conflict
          ? {
              status: "ambiguous",
              candidates: candidates.map((path) => ({ path })),
            }
          : undefined,
      );
      if (!conflict && candidates.length === 1) out.add(candidates[0]);
    }
  }
  return out;
}
