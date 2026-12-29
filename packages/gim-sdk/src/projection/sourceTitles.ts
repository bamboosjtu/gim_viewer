import type { SourceRecord } from "../source/sourceEvidence.js";
import type { EngineeringSources } from "../source/buildSources.js";
import type { SourceDocument } from "../source/sourceGraph.js";
const meaningful = (value: string) =>
  !!value.trim() &&
  !/^(?:NULL\d*|无|--?|\/|其他|其它|软件自动生成|&.*)$/i.test(value.trim());
// Display hints only. Never use the discipline to infer an equipment owner.
const disciplines = new Map([
  ["A", "电气"],
  ["U", "土建"],
  ["G", "水工及消防"],
  ["S", "暖通"],
]);

function instanceName(
  fields: readonly { keys?: readonly string[]; value: string }[],
) {
  let name: string | undefined;
  for (const field of fields) {
    if (
      !field.keys?.some((k) => /^(工程中名称|PROJECTNAME)$/i.test(k)) ||
      !meaningful(field.value)
    )
      continue;
    if (name && name !== field.value.trim()) return undefined;
    name = field.value.trim();
  }
  return name;
}

/** Keep conflicting document/instance associations separate. No new reads. */
export function contextTitles(
  sources: EngineeringSources,
  docs: ReadonlyMap<string, SourceDocument>,
  records: ReadonlyMap<string, SourceRecord>,
) {
  const names = new Map<string, string>();
  for (const alias of sources.graph.aliases) {
    if (alias.status !== "ambiguous") continue;
    // A shared template label is useful even when the instance is unknown.
    // No candidate is selected or given this declaration's FAM.
    const first = records.get(alias.candidates[0])?.name;
    if (
      first &&
      meaningful(first) &&
      alias.candidates.every((id) => records.get(id)?.name === first)
    )
      names.set(alias.sourceId, first);
  }
  for (const { occurrenceId, path } of sources.graph.contextFamilies ?? []) {
    const doc = docs.get(path);
    const name = doc && instanceName(doc.fields);
    if (name) names.set(occurrenceId, name);
  }
  for (const link of sources.ifcMatches) {
    if (
      link.status !== "confirmed" ||
      link.devSourceIds.length ||
      names.has(link.cbmOccurrenceId)
    )
      continue;
    const name = records.get(link.ifcSourceIds[0])?.name;
    if (name && meaningful(name)) names.set(link.cbmOccurrenceId, name);
  }
  return names;
}

export function cbmTitle(
  doc: SourceDocument | undefined,
  path: string,
  level: string,
  instance: string | undefined,
  record: SourceRecord | undefined,
) {
  const fields = doc?.fields ?? [];
  const field = (key: string) =>
    fields.find((f) => f.keys[0]?.toUpperCase() === key)?.value.trim();
  const code = field("SYSCLASSIFYNAME");
  if (level === "F2" && code && !field("NAME"))
    return (disciplines.get(code) ?? "") + "专业〔" + code + "〕";
  if (level === "PARTINDEX") {
    const part = field("PARTNAME");
    const title = record ? sourceRecordTitle(record) : instance;
    if (title && title !== part)
      return title + (part && meaningful(part) ? "〔" + part + "〕" : "");
  }
  if (instance) return instance;
  const declared = fields.some(
    (f) =>
      /^(?:NAME|PARTNAME|PROJECTNAME|SYSTEMNAME\d+)$/i.test(f.keys[0]) &&
      meaningful(f.value),
  );
  if (!declared && record) return sourceRecordTitle(record);
  // A design code identifies the row even when the IFC link is ambiguous.
  // Do not borrow an instance name or bind to one of the candidate products.
  if (
    !declared &&
    (level === "F4" || level === "F3") &&
    code &&
    meaningful(code)
  )
    return (level === "F4" ? "设施" : "系统") + "〔" + code + "〕";
  return sourceDocumentTitle(doc, path);
}

/** Only disambiguate siblings. Each pass extends a suffix by one declared name. */
export function distinguishSystems(
  rows: { node: { title: string }; doc: SourceDocument }[],
) {
  if (rows.length < 2) return;
  const items = rows.map(({ node, doc }) => ({
    node,
    names: doc.fields
      .filter(
        (f) => /^SYSTEMNAME[1-4]$/i.test(f.keys[0]) && meaningful(f.value),
      )
      .sort((a, b) => a.keys[0].localeCompare(b.keys[0]))
      .map((f) => f.value.trim()),
    code: doc.fields
      .find((f) => /^SYSCLASSIFYNAME$/i.test(f.keys[0]))
      ?.value.trim(),
  }));
  for (let depth = 2; depth <= 5; depth++) {
    const counts = new Map<string, number>();
    for (const { node } of items)
      counts.set(node.title, (counts.get(node.title) ?? 0) + 1);
    for (const { node, names, code } of items) {
      if (counts.get(node.title) === 1) continue;
      if (depth <= 4 && names.length)
        node.title = "F3 " + names.slice(-depth).join(" / ");
      if (depth === 5 && code) node.title += "〔" + code + "〕";
    }
  }
}
export function sourceRecordTitle(record: SourceRecord): string {
  const name = instanceName(record.properties);
  if (name) return name;
  return record.name || record.source_type || "未命名来源";
}
export function sourceDocumentTitle(
  doc: SourceDocument | undefined,
  fallback: string,
): string {
  const fields = doc?.fields ?? [];
  const own = fields
    .filter(
      (field) =>
        /^(?:NAME|PARTNAME|PROJECTNAME)$/i.test(field.keys[0]) &&
        meaningful(field.value),
    )
    .map((field) => field.value)[0];
  if (own) return own;
  const systems = fields.filter(
    (field) =>
      /^SYSTEMNAME\d+$/i.test(field.keys[0]) && meaningful(field.value),
  );
  if (systems.length) return systems[systems.length - 1].value;
  const stem = fallback
    .split(/[\\/]/)
    .pop()!
    .replace(/\.[^.]+$/, "");
  return /^[0-9a-f-]{32,36}$/i.test(stem)
    ? `未命名来源（${stem.slice(0, 8)}）`
    : stem === "project"
      ? "工程入口"
      : stem;
}
