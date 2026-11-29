export function decodeText(value) {
  const unicode = value.replace(
    /\\X([24])\\([0-9a-f]+)\\X0\\/gi,
    (encoded, width, hex) => {
      const stride = Number(width) * 2;
      if (hex.length % stride) return encoded;
      let result = "";
      for (let i = 0; i < hex.length; i += stride) {
        const n = parseInt(hex.slice(i, i + stride), 16);
        if (n > 0x10ffff) return encoded;
        result +=
          stride === 4 ? String.fromCharCode(n) : String.fromCodePoint(n);
      }
      return result;
    },
  );
  return unicode.replace(/(?:\\X\\[0-9a-f]{2})+/gi, (segment) => {
    const bytes = Uint8Array.from(segment.match(/[0-9a-f]{2}/gi), (b) =>
      parseInt(b, 16),
    );
    return new TextDecoder("gb18030").decode(bytes);
  });
}

function argumentsOf(body) {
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
export function scanStep(text) {
  const rows = new Map(),
    diagnostics = [];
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
    let statement = text.slice(start, i).trim();
    start = i + 1;
    if (statement.includes("/*"))
      statement = statement
        .replace(/'(?:''|[^'])*'|\/\*[\s\S]*?\*\//g, (s) =>
          s.startsWith("/") ? " " : s,
        )
        .trim();
    if (/^DATA$/i.test(statement)) {
      inside = true;
      continue;
    }
    if (/^ENDSEC$/i.test(statement)) {
      inside = false;
      continue;
    }
    if (!inside) continue;
    const m = /^#(\d+)\s*=\s*([A-Z][A-Z0-9_]*)\s*\(([\s\S]*)\)$/i.exec(
      statement,
    );
    if (!m || !Number.isSafeInteger(Number(m[1]))) {
      diagnostics.push(
        { code: "incomplete-relationship" },
        { code: "incomplete-product" },
      );
      continue;
    }
    const expressId = Number(m[1]);
    if (rows.has(expressId))
      throw Error("Duplicate IFC expressId #" + expressId);
    rows.set(expressId, { expressId, ifcType: m[2].toUpperCase(), body: m[3] });
  }
  if (inside || quoted)
    diagnostics.push(
      { code: "incomplete-relationship" },
      { code: "incomplete-product" },
    );
  if (!rows.size) throw Error("IFC DATA section contains no readable entities");
  function get(id) {
    const row = rows.get(id);
    if (row && !row.args) {
      try {
        row.args = argumentsOf(row.body);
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
    return row;
  }
  return { rows, get, diagnostics };
}
