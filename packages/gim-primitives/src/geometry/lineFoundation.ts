import type { KeyValueModFile, LineModDiagnostic } from "./ir.js";
import { PARSER_LIMITS, parseBoundedCount } from "../parserLimits.js";
import { numeric } from "./lineTopology.js";
type Kv = Record<string, string>;
type NumberField = (key: string, required?: boolean) => number | undefined;

function stepped(
  raw: Kv,
  number: NumberField,
  diagnostics: LineModDiagnostic[],
  issue: (key: string) => void,
): KeyValueModFile {
  const slope = (key: string) => {
    const fields = ["α" + key, "Alpha" + key, "alpha" + key].filter(
      (k) => raw[k] !== undefined,
    );
    const values = new Set(fields.map((k) => number(k)));
    if (values.size > 1) {
      issue(fields[0]);
      return;
    }
    return [...values][0];
  };
  const countKey = raw.Number !== undefined ? "Number" : "N";
  const n = number(countKey);
  const steps = [];
  if (n !== undefined && Number.isSafeInteger(n) && n > 0) {
    const count = parseBoundedCount(String(n), countKey);
    if (
      raw.N !== undefined &&
      raw.Number !== undefined &&
      number("N") !== count
    )
      issue("N");
    for (let index = 1; index <= count; index++)
      steps.push({
        index,
        H: number("H" + index),
        B: number("B" + index),
        L: number("L" + index),
      });
    for (const key of Object.keys(raw)) {
      const slot = /^[HBL](\d+)$/.exec(key);
      if (slot && (Number(slot[1]) < 1 || Number(slot[1]) > count)) issue(key);
    }
  } else if (n !== undefined) issue(countKey);
  return {
    signature: "stepped-footing",
    type: raw.type,
    H: number("H"),
    b: number("b"),
    Number: n,
    slopeX: slope("1"),
    slopeY: slope("2"),
    steps,
    raw,
    diagnostics,
  };
}

export function foundation(
  raw: Kv,
  keySignature: string,
  path: string,
  lines: Map<string, number>,
  conflicts: Set<string>,
): KeyValueModFile {
  const diagnostics: LineModDiagnostic[] = [];
  const issue = (key: string, reason = "invalid-step-count") => {
    if (diagnostics.length < 256)
      diagnostics.push({
        path,
        line: lines.get(key) ?? lines.get("type") ?? 1,
        reason: reason + ":" + key,
        raw: raw[key],
      });
  };
  for (const key of conflicts) issue(key, "conflicting-field");
  const number: NumberField = (key, required = true) => {
    const result = conflicts.has(key) ? undefined : numeric(raw[key]);
    if (result === undefined && (required || raw[key] !== undefined))
      issue(key, "invalid-or-missing-number");
    return result;
  };
  const type = raw.type;
  if (
    !conflicts.has("type") &&
    (type === "台阶底板基础" || type === "台阶基础")
  )
    return stepped(raw, number, diagnostics, issue);
  const spec = forms.get(type);
  if (spec && !conflicts.has("type")) {
    return readForm(raw, spec, number, issue, diagnostics);
  }
  const cap = type === "承台挖孔桩基础" || type === "承台灌注桩基础";
  const pile = type === "挖孔桩基础" || type === "灌注桩单桩基础";
  const unknown = (): KeyValueModFile => ({
    signature: "unknown",
    keySignature,
    raw,
    diagnostics,
  });
  if ((!cap && !pile) || conflicts.has("type")) {
    if (type) issue("type", "unknown-foundation");
    return unknown();
  }
  const H1 = number("H1"),
    H2 = number("H2"),
    H3 = number("H3"),
    H4 = number("H4"),
    d = number("d");
  const D = number("D");
  if (
    H1 === undefined ||
    H2 === undefined ||
    H3 === undefined ||
    H4 === undefined ||
    d === undefined
  )
    return unknown();
  return {
    signature: "type,H1,H2,H3,H4,d,e1,e2",
    foundationKind: cap ? "pile-cap" : "single-pile",
    type,
    H1,
    H2,
    H3,
    H4,
    d,
    D,
    H5: number("H5", cap),
    H6: number("H6", cap),
    ...(cap ? { pileCap: readCap(raw, number, issue) } : {}),
    e1: number("e1", cap),
    e2: number("e2", cap),
    raw,
    diagnostics,
  };
}

function readCap(
  raw: Kv,
  number: NumberField,
  issue: (key: string, reason: string) => void,
) {
  const ZCOUNT = number("ZCOUNT"),
    cs = number("cs");
  if (cs !== 0 && cs !== 1) issue("cs", "invalid-column-shape");
  const positions = pilePositions(raw, ZCOUNT, issue);
  return {
    ZCOUNT,
    cs,
    b: number("b"),
    B1: number("B1"),
    L1: number("L1"),
    positions,
  };
}

function pilePositions(
  raw: Kv,
  ZCOUNT: number | undefined,
  issue: (key: string, reason: string) => void,
) {
  if (ZCOUNT !== undefined) {
    if (!Number.isSafeInteger(ZCOUNT) || ZCOUNT <= 0)
      issue("ZCOUNT", "invalid-pile-count");
    else parseBoundedCount(String(ZCOUNT), "ZCOUNT");
  }
  const positions: Array<[number, number, number]> = [];
  const source = raw.ZPOSTARRAY ?? "";
  const pattern = /\(([^()]*)\)/g;
  let previous = 0;
  for (const m of source.matchAll(pattern)) {
    const [x, y, z, extra] = m[1].split(/[,，]/, 4);
    const tuple = [x, y, z].map(numeric);
    const delimiter = source.slice(previous, m.index).trim();
    if (
      extra !== undefined ||
      tuple.some((v) => v === undefined) ||
      (previous ? !/^[,，]$/.test(delimiter) : delimiter !== "")
    ) {
      issue("ZPOSTARRAY", "invalid-pile-position");
      break;
    }
    previous = m.index + m[0].length;
    positions.push(tuple as [number, number, number]);
    if (positions.length > PARSER_LIMITS.maxArrayItems)
      throw Error("桩位数量超过安全上限");
  }
  if (ZCOUNT !== positions.length || source.slice(previous).trim())
    issue("ZPOSTARRAY", "pile-count");
  return positions;
}

const forms = new Map<string, [number, string, string?]>([
  ["直锚式岩石锚桩基础", [30, "H1 H2 d B1 L1 ZCOUNT"]],
  ["承台式岩石锚桩基础", [31, "H1 H2 H3 d cs b B1 L1 e1 e2 ZCOUNT"]],
  ["嵌固式岩石锚桩基础", [32, "H1 H2 H3 d D"]],
  ["斜锚式岩石锚桩基础", [33, "H1 H2 d D B L e1 e2 α1 α2"]],
  ["掏挖基础", [34, "H1 H2 H3 d D α1 α2"]],
  ["斜坡底板基础", [37, "H1 H2 H3 b L1 L2 B1 B2 α1 α2"]],
  ["复合式沉井基础", [38, "H1 H2 H3 H4 b D t B1 B2 L1 L2"]],
  ["筏板基础", [39, "H1 H2 H3 b1 b2 B1 B2 L1 L2"]],
  ["直埋式基础", [40, "H1 d t", "D B H2"]],
  ["钢套筒式基础", [41, "H1 d t", "H2 H3 H4 D1 D2 B1 B2"]],
  ["装配式直柱固接型基础", [42, "H1 H2 H3 D B1 B2 L1 L2"]],
  ["装配式直柱铰接型基础", [43, "H1 H2 d B1 B2 L1 L2", "H3 B H L"]],
  ["装配式金属支架型基础", [44, "H1 H2 H3 H4 b1 b2 B1 B2 L1 L2 n1 n2"]],
  [
    "装配式混凝土构件支架型基础",
    [45, "H1 H2 H3 H4 H5 b1 b2 b3 B1 B2 L1 L2 n1"],
  ],
]);

function readLayers(
  raw: Kv,
  table: number,
  v: Record<string, number>,
  number: NumberField,
  issue: (k: string, reason: string) => void,
) {
  for (const k of table === 44 ? ["n1", "n2"] : ["n1"])
    if (!Number.isSafeInteger(v[k]) || v[k] < 1 || v[k] > 1024)
      issue(k, "invalid-layer-count");
  for (const key of table === 44 ? ["S1", "S2"] : ["S1"])
    if (!raw[key]?.trim()) issue(key, "missing-section");
  if (table === 44 && v.n1 <= 1024)
    for (let i = 1; i <= v.n1; i++) {
      const k = "HX" + i;
      const value = number(k);
      if (value != null) v[k] = value;
    }
}

function readForm(
  raw: Kv,
  spec: [number, string, string?],
  number: NumberField,
  issue: (k: string, reason: string) => void,
  diagnostics: LineModDiagnostic[],
): KeyValueModFile {
  const type = raw.type;
  const [table, required, optional = ""] = spec;
  const dimensions: Record<string, number> = {};
  for (const key of [
    ...required.split(" "),
    ...optional.split(" ").filter(Boolean),
  ]) {
    const names = key.startsWith("α")
      ? [key, "alpha" + key[1], "Alpha" + key[1]].filter((k) => raw[k] != null)
      : [key];
    if (names.length > 1 && new Set(names.map((k) => raw[k])).size > 1) {
      issue(key, "conflicting-field");
      continue;
    }
    const value = number(names[0] ?? key, !optional.split(" ").includes(key));
    if (value != null) dimensions[key] = value;
  }
  if (table === 44 || table === 45)
    readLayers(raw, table, dimensions, number, issue);
  if (table === 31 && ![0, 1].includes(dimensions.cs))
    issue("cs", "invalid-column-shape");
  const positions =
    table === 30 || table === 31
      ? pilePositions(raw, dimensions.ZCOUNT, issue)
      : [];
  return {
    signature: "foundation",
    type,
    table,
    dimensions,
    positions,
    raw,
    diagnostics,
  };
}
