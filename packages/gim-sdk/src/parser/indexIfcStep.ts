function argumentsOf(body: string) {
  let depth = 0,
    start = 0,
    quoted = false;
  const values = [];
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === "'") {
      if (quoted && body[i + 1] === "'") i++;
      else quoted = !quoted;
    } else if (!quoted) {
      if (c === "(") depth++;
      if (c === ")" && --depth < 0) throw Error("Unbalanced IFC arguments");
      if (c === "," && !depth) {
        values.push(body.slice(start, i).trim());
        start = i + 1;
      }
    }
  }
  if (quoted || depth) throw Error("Unterminated IFC arguments");
  if (start || body.trim()) values.push(body.slice(start).trim());
  return values;
}

// STEP terminates records with semicolons outside strings and comments.
// Keep the spelling of each value until a rule requests that entity.
interface IndexedRecord {
  expressId: number;
  ifcType: string;
  body?: string;
  args?: string[];
}
export function indexIfcStep(text: string) {
  const rows = new Map<number, IndexedRecord>(),
    diagnostics: { code: string; expressId?: number }[] = [];
  let start = 0,
    quoted = false,
    inside = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "'") {
      if (quoted && text[i + 1] === "'") i++;
      else quoted = !quoted;
      continue;
    }
    if (quoted) continue;
    if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      if (end < 0) break;
      i = end + 1;
      continue;
    }
    if (c !== ";") continue;
    const statement = stripComments(text.slice(start, i).trim());
    start = i + 1;
    if (/^DATA$/i.test(statement)) {
      inside = true;
      continue;
    }
    if (/^ENDSEC$/i.test(statement)) {
      inside = false;
      continue;
    }
    if (!inside) continue;
    addRecord(statement);
  }
  if (inside || quoted || text.slice(start).trim())
    diagnostics.push(
      { code: "incomplete-relationship" },
      { code: "incomplete-product" },
    );
  if (!rows.size) throw Error("IFC DATA section contains no readable entities");
  function addRecord(statement: string) {
    const m = /^#(\d+)\s*=\s*([A-Z][A-Z0-9_]*)\s*\(([\s\S]*)\)$/i.exec(
      statement,
    );
    if (!m || !Number.isSafeInteger(Number(m[1]))) {
      diagnostics.push(
        { code: "incomplete-relationship" },
        { code: "incomplete-product" },
      );
      return;
    }
    const expressId = Number(m[1]);
    if (rows.has(expressId))
      throw Error("Duplicate IFC expressId #" + expressId);
    rows.set(expressId, { expressId, ifcType: m[2].toUpperCase(), body: m[3] });
  }
  function get(id: number) {
    const row = rows.get(id);
    if (row && !row.args) {
      try {
        row.args = argumentsOf(row.body!);
      } catch {
        row.args = [];
        diagnostics.push({
          code: row.ifcType.startsWith("IFCREL")
            ? "incomplete-relationship"
            : "incomplete-product",
          expressId: id,
        });
      }
      delete row.body;
    }
    return row as (IndexedRecord & { args: string[] }) | undefined;
  }
  return { rows, get, diagnostics };
}

function stripComments(statement: string) {
  if (!statement.includes("/*")) return statement;
  return statement
    .replace(/'(?:''|[^'])*'|\/\*[\s\S]*?\*\//g, (s) =>
      s.startsWith("/") ? " " : s,
    )
    .trim();
}
