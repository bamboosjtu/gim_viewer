import { parseFamPhysicalRecords } from "@gim/powerline-core";
export function addFamily(builder, entityId, path, cache, section) {
  const raw = cache.getText(path);
  const rows =
    raw == null
      ? []
      : parseFamPhysicalRecords(raw).filter((row) => row.kind === "property");
  const complete =
    raw != null &&
    raw.trim() !== "" &&
    rows.every((r) => r.segments.length >= 2 && r.segments[0].trim());
  const scope = builder.scope(
    path,
    path,
    section,
    raw == null ? "failed" : "complete",
    complete ? "ok" : "partial",
    entityId,
  );
  if (!complete)
    builder.diagnostic("fam-incomplete", "FAM 属性区段读取不完整", scope);
  for (const row of rows) {
    if (row.segments.length < 2) continue;
    const [label, machine, ...values] = row.segments;
    const key = values.length ? machine.trim() : label.trim();
    const value = values.length ? values.join("=") : machine;
    const locationId = builder.locate(path, path, {
      kind: "record",
      field: key,
      line: row.sourceLine,
      section: row.section,
    });
    builder.project.attributes.push({
      entityId,
      scopeId: scope.scopeId,
      locationId,
      keys: [label.trim(), key],
      raw: value,
      rawLine: row.rawLine,
      section,
    });
  }
}

export async function fileEdges(
  reader,
  builder,
  entityId,
  path,
  keyPattern,
  pathPattern,
) {
  const doc = await reader.readDocument(path),
    out = new Set();
  const scope = builder.scope(
    path,
    path,
    "references",
    "complete",
    "ok",
    entityId,
  );
  for (const field of doc.fields) {
    const key = field.keys[0];
    if (!keyPattern.test(key) || !pathPattern.test(field.value)) continue;
    const candidates = reader.entryIndex.candidates(field.value, path);
    builder.reference(
      path,
      path,
      key,
      field.value,
      candidates,
      field.line,
      scope,
    );
    if (candidates.length === 1) out.add(candidates[0]);
  }
  return out;
}
