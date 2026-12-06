import type { SourceDiagnostic } from "@gim/gim-primitives/geometry/ir.js";
import type { ParseDiagnostic, ParseStatus } from "./types.js";

/** Keep legacy SourceDiagnostic payloads, but expose one browser-facing shape. */
export function fromSourceDiagnostic(row: SourceDiagnostic): ParseDiagnostic {
  return {
    severity: "warning",
    code: row.kind,
    message: `${row.field}: ${row.kind}`,
    path: row.path,
    ...(row.lines[0] === undefined ? {} : { line: row.lines[0] }),
    ...(row.values.length ? { rawValue: row.values.join(" | ") } : {}),
  };
}

export function parseStatus(
  diagnostics: readonly ParseDiagnostic[],
  hasValue: boolean,
): ParseStatus {
  if (diagnostics.some((row) => row.severity === "error") && !hasValue)
    return "failed";
  if (diagnostics.length) return "partial";
  return hasValue ? "ok" : "empty";
}

/** A non-empty source row that cannot produce a stable KEY=VALUE pair. */
export function malformedLineDiagnostic(
  path: string,
  code: string,
  count: number,
  firstLine?: number,
): ParseDiagnostic {
  return {
    severity: "error",
    code,
    message: `${count} malformed line${count === 1 ? "" : "s"}; expected KEY=VALUE`,
    path,
    ...(firstLine === undefined ? {} : { line: firstLine }),
  };
}
