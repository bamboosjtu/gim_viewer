const natural = (value) =>
  /^\d+$/.test(value) && Number.isSafeInteger(Number(value));

// A section ordinal is a source location, including empty explicitly named
// sections. Leg and subleg headings stay inside their enclosing Body.
export function towerSections(text) {
  if (!/^\s*HNum\s*,/im.test(text ?? "")) return null;
  const groups = [];
  let group;
  for (const [index, raw] of text.split(/\r\n|[\r\n]/).entries()) {
    const line = raw.trim();
    if (/^Body\d+$/i.test(line)) {
      if (groups.length >= 500000) return null;
      group = { counts: new Map(), rods: [], complete: true };
      groups.push(group);
    } else if (/^[PR]\s*,/i.test(line)) {
      if (!group) return null;
      if (group.rods.length >= 500000 || group.counts.size >= 500000)
        return null;
      const fields = line.split(",").map((t) => t.trim());
      if (fields[0].toUpperCase() === "R")
        group.rods.push({ line: raw, lineNumber: index + 1 });
      else if (natural(fields[1]) && fields.length >= 5) {
        const id = Number(fields[1]);
        group.counts.set(id, (group.counts.get(id) ?? 0) + 1);
      } else group.complete = false;
    }
  }
  return groups;
}

export function crossingRecords(text) {
  if (!/^\s*CODE\s*=/im.test(text ?? "")) return null;
  const points = [],
    lines = [],
    counts = new Map(),
    seen = new Set();
  let complete = true;
  for (const raw of text.split(/\r\n|[\r\n]/)) {
    const m = /^\s*((?:POINT|LINE)(?:NUM|\d+))\s*=\s*(.*)$/i.exec(raw);
    if (!m) continue;
    const k = m[1].toUpperCase(),
      fields = m[2].split(",").map((v) => v.trim());
    if (seen.has(k)) complete = false;
    if (seen.size >= 1000002) return null;
    seen.add(k);
    if (k.endsWith("NUM")) {
      if (natural(fields[0]) && fields.length === 1)
        counts.set(k, Number(fields[0]));
      else complete = false;
    } else if (
      k.startsWith("POINT") &&
      fields.length === 5 &&
      natural(fields[0])
    )
      points.push({ id: Number(fields[0]) });
    else if (
      k.startsWith("LINE") &&
      fields.length === 2 &&
      fields.every(natural)
    )
      lines.push({ fromId: Number(fields[0]), toId: Number(fields[1]) });
    else complete = false;
  }
  return {
    points,
    lines,
    complete:
      complete &&
      counts.get("POINTNUM") === points.length &&
      counts.get("LINENUM") === lines.length,
  };
}
