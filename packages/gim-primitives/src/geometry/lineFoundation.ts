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
  if (!conflicts.has("type") && type === "台阶底板基础")
    return stepped(raw, number, diagnostics, issue);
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
  return {
    ZCOUNT,
    cs,
    b: number("b"),
    B1: number("B1"),
    L1: number("L1"),
    positions,
  };
}
