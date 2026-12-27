import type {
  LineModDiagnostic,
  LocalLinePoint,
  PointLineModFile,
  LineRecord,
  StringConnectionModFile,
} from "./ir.js";
import { PARSER_LIMITS, parseBoundedCount } from "../parserLimits.js";

export function numeric(raw?: string) {
  const text = raw?.trim();
  if (!text || !/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?$/i.test(text))
    return;
  const v = Number(text);
  if (Number.isFinite(v)) return v;
}
function id(s: string) {
  const v = Number(s);
  return /^\d+$/.test(s.trim()) && Number.isSafeInteger(v) ? v : undefined;
}
function local(
  parts: string[],
  sourceLine: number,
): LocalLinePoint | undefined {
  if (parts.length !== 4) return;
  const key = id(parts[0]),
    [x, y, z] = parts.slice(1).map(numeric);
  if (
    key === undefined ||
    x === undefined ||
    y === undefined ||
    z === undefined
  )
    return;
  return { id: key, x, y, z, sourceLine };
}
function notice(path: string, issues: LineModDiagnostic[]) {
  return (line: number, reason: string, raw?: string) => {
    if (issues.length < 256)
      issues.push({ path, line, reason, raw: raw?.slice(0, 512) });
  };
}
type Warn = ReturnType<typeof notice>;
function record(
  path: string,
  row: string,
  index: number,
  sourceLine: number,
  warn: Warn,
): LineRecord | undefined {
  const value = row.slice(row.indexOf("=") + 1);
  const nodeIds: (number | null)[] = [];
  for (let start = 0; start <= value.length;) {
    if (nodeIds.length >= PARSER_LIMITS.maxArrayItems)
      throw Error("LINE 节点数超过安全上限");
    const end = value.indexOf(",", start);
    const n = id(value.slice(start, end < 0 ? undefined : end));
    if (n === undefined) warn(sourceLine, "invalid-node-id", row);
    nodeIds.push(n ?? null);
    if (end < 0) break;
    start = end + 1;
  }
  if (nodeIds.length < 2) {
    warn(sourceLine, "short-line", row);
    return;
  }
  return { path, index, nodeIds, sourceLine, raw: row };
}
function readPoint(
  doc: PointLineModFile,
  value: string,
  sourceLine: number,
  raw: string,
  warn: Warn,
) {
  const parts = value.split(",", 6).map((x) => x.trim());
  const point = local(parts.slice(0, 4), sourceLine);
  if (!point) {
    warn(sourceLine, "invalid-point", raw);
    return;
  }
  if (parts.length === 4) doc.localPoints.push(point);
  else if (
    parts.length === 5 &&
    parts[4] &&
    Math.abs(point.x) <= 90 &&
    Math.abs(point.y) <= 180
  ) {
    doc.points.push({
      id: point.id,
      lat: point.x,
      lon: point.y,
      alt: point.z,
      type: parts[4],
    });
  } else {
    warn(sourceLine, "invalid-geographic-point", raw);
    return;
  }
  return point.id;
}
function expand(doc: PointLineModFile, ids: Map<number, number>, warn: Warn) {
  for (const line of doc.lines) {
    for (let i = 1; i < line.nodeIds.length; i++) {
      const fromId = line.nodeIds[i - 1],
        toId = line.nodeIds[i];
      if (
        fromId === null ||
        toId === null ||
        ids.get(fromId) !== 1 ||
        ids.get(toId) !== 1
      ) {
        warn(line.sourceLine, "unresolved-endpoint", line.raw);
        continue;
      }
      doc.edges.push({
        fromId,
        toId,
        lineIndex: line.index,
        segmentIndex: i - 1,
      });
    }
  }
}
function setSpace(doc: PointLineModFile, role: string, warn: Warn) {
  const protection = /^(?:DRAINAGE_CANALS|SLOPE_PROTECTION)$/i.test(role);
  if (doc.localPoints.length) {
    if (protection && !doc.points.length) doc.space = "local";
    else {
      doc.space = "ambiguous";
      warn(doc.localPoints[0].sourceLine, "unconfirmed-coordinate-space");
    }
  } else if (protection && doc.points.length) {
    doc.space = "ambiguous";
    warn(1, "conflicting-coordinate-space");
  }
}
/** B.66 and B.73 share topology, never coordinate semantics. */
export function pointTable(
  lines: string[],
  path: string,
  role = "",
): PointLineModFile {
  const doc: PointLineModFile = {
    code: "",
    pointNum: 0,
    lineNum: 0,
    space: "geographic",
    points: [],
    localPoints: [],
    lines: [],
    edges: [],
    diagnostics: [],
  };
  const warn = notice(path, doc.diagnostics);
  const ids = new Map<number, number>(),
    slots = new Set<string>();
  let edgeCount = 0;
  const declarations: Record<string, number> = {};
  for (const [i, raw] of lines.entries()) {
    const line = i + 1;
    const m =
      /^\s*(CODE|POINTNUM|LINENUM|POINT\d+|LINE\d+)\s*=\s*(.*?)\s*$/i.exec(raw);
    if (!m) continue;
    const key = m[1].toUpperCase(),
      value = m[2];
    if (slots.has(key)) {
      warn(line, "duplicate-slot", raw);
      continue;
    }
    slots.add(key);
    if (key === "CODE") {
      doc.code = value;
      continue;
    }
    if (key === "POINTNUM" || key === "LINENUM") {
      declarations[key] = line;
      if (id(value) === undefined) warn(line, "invalid-count", raw);
      else
        doc[key === "POINTNUM" ? "pointNum" : "lineNum"] = parseBoundedCount(
          value,
          key,
        );
      continue;
    }
    if (key.startsWith("POINT")) {
      addPoint(doc, ids, value, line, raw, warn);
    } else {
      const index = id(key.slice(4));
      if (index === undefined) {
        warn(line, "invalid-line-index", raw);
        continue;
      }
      const result = record(path, raw, index, line, warn);
      if (!result) continue;
      edgeCount += result.nodeIds.length - 1;
      if (edgeCount > PARSER_LIMITS.maxGeometryInstances)
        throw Error("LINE 派生边数超过安全上限");
      doc.lines.push(result);
    }
  }
  setSpace(doc, role, warn);
  checkDeclarations(doc, declarations, warn);
  expand(doc, ids, warn);
  return doc;
}

export function stringContacts(
  lines: string[],
  path: string,
  tower = false,
): StringConnectionModFile {
  const diagnostics: LineModDiagnostic[] = [],
    warn = notice(path, diagnostics);
  const contacts = new Map<number, LocalLinePoint | null>();
  let count = 0;
  for (const [i, raw] of lines.entries()) {
    const line = raw.trim();
    if (!line || /^(?:#|;|\/\/)/.test(line)) continue;
    if (!/^G\s*,/i.test(line)) {
      if (!tower) warn(i + 1, "unexpected-contact-record", raw);
      continue;
    }
    const tokens = line.split(",", 7);
    if (tower && tokens.length === 6) continue;
    if (++count > PARSER_LIMITS.maxGeometryInstances)
      throw Error("G 接线点超过安全上限");
    const point = local(tokens.slice(1), i + 1);
    if (!point) {
      warn(i + 1, "invalid-contact", raw);
      continue;
    }
    if (tower) warn(i + 1, "mixed-contact", raw);
    if (contacts.has(point.id)) {
      contacts.set(point.id, null);
      warn(i + 1, "duplicate-contact", raw);
      continue;
    }
    if (point.id !== count - 1) warn(i + 1, "contact-sequence", raw);
    contacts.set(point.id, point);
  }
  return {
    connectionPoints: [...contacts.values()].filter(
      (p): p is LocalLinePoint => p !== null,
    ),
    diagnostics,
  };
}

function addPoint(
  doc: PointLineModFile,
  ids: Map<number, number>,
  value: string,
  line: number,
  raw: string,
  warn: Warn,
) {
  if (
    doc.points.length + doc.localPoints.length >=
    PARSER_LIMITS.maxGeometryInstances
  )
    throw Error("POINT 记录数超过安全上限");
  const n = readPoint(doc, value, line, raw, warn);
  if (n !== undefined) {
    if (ids.has(n)) warn(line, "duplicate-point", raw);
    ids.set(n, (ids.get(n) ?? 0) + 1);
  }
}

function checkDeclarations(
  doc: PointLineModFile,
  declarations: Record<string, number>,
  warn: Warn,
) {
  if (doc.pointNum !== doc.points.length + doc.localPoints.length)
    warn(declarations.POINTNUM ?? 1, "point-count");
  if (doc.lineNum !== doc.lines.length)
    warn(declarations.LINENUM ?? 1, "line-count");
}
