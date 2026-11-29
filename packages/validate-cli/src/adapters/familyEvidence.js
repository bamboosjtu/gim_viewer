// The checker reads original FAM lines. Display projections can collapse
// repeated keys or substitute a label, so they cannot prove field absence.
export function readFamily(text, station = false) {
  const sections = new Map();
  let section = "默认";
  function current() {
    if (!sections.has(section))
      sections.set(section, { records: [], complete: true });
    return sections.get(section);
  }
  for (const [i, rawLine] of (text ?? "").split(/\r\n|[\r\n]/).entries()) {
    const line = rawLine.trim();
    if (!line) continue;
    const header = /^\[(.+)\]$/.exec(line);
    if (header) {
      section = header[1];
      current();
      continue;
    }
    let fields = line.split("=");
    if (station && fields.length === 1) {
      const tagged = /^([^#]+)#([^#]+)#(.*)$/.exec(line);
      if (tagged) fields = [tagged[2], tagged[1], tagged[3]];
    }
    const keyCount = fields.length >= 3 ? 2 : 1;
    const keys = fields
      .slice(0, keyCount)
      .map((k) => k.trim())
      .filter(Boolean);
    if (!keys.length || fields.length < 2) {
      current().complete = false;
      continue;
    }
    current().records.push({
      keys,
      raw: fields.slice(keyCount).join("="),
      rawLine,
      line: i + 1,
      section,
    });
  }
  return sections;
}

export function recordFamily(
  builder,
  id,
  path,
  sourceId,
  selector,
  sections,
  read,
  complete,
) {
  const scope = builder.scope(
    sourceId,
    path,
    selector,
    read ? "complete" : "failed",
    complete ? "ok" : "partial",
    id,
  );
  if (!complete)
    builder.diagnostic("fam-incomplete", "FAM 属性区段读取不完整", scope);
  for (const group of sections)
    for (const r of group.records) {
      const locationId = builder.locate(sourceId, path, {
        kind: "record",
        field: r.keys.at(-1),
        line: r.line,
        section: r.section,
      });
      builder.project.attributes.push({
        entityId: id,
        scopeId: scope.scopeId,
        locationId,
        keys: r.keys,
        raw: r.raw,
        rawLine: r.rawLine,
        section: selector,
      });
    }
}
