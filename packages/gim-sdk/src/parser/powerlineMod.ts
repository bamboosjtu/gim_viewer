/** Transmission line records only. Never fall through to Device XML. */
import {
  classifyLineMod,
  parseLineMod,
} from "@gim/gim-primitives/geometry/lineModParser.js";
import type { ParseResult } from "./types.js";

export {
  classifyLineMod,
  parseHNumCommaRecord,
  parseKeyValue,
  parseLineMod,
  parsePointLine,
  parseSectionKvRecord,
} from "@gim/gim-primitives/geometry/lineModParser.js";

export function parsePowerlineModResult(
  text: string,
  path: string,
  role = "",
): ParseResult<ReturnType<typeof parseLineMod>> {
  if (!text.trim()) return { value: null, status: "empty", diagnostics: [] };
  try {
    const value = parseLineMod(text, path, role);
    const notes =
      "diagnostics" in value.records ? (value.records.diagnostics ?? []) : [];
    const diagnostics = notes.map((d) => ({
      severity: "warning" as const,
      code: d.reason,
      path,
      message: d.reason,
      line: d.line,
      rawValue: d.raw,
    }));
    return {
      value,
      status: diagnostics.length ? "partial" : "ok",
      diagnostics,
    };
  } catch (error) {
    const status = classifyLineMod(text, role) ? "failed" : "unsupported";
    return {
      value: null,
      status,
      diagnostics: [
        {
          severity: "error",
          code: "powerline-mod-" + status,
          path,
          message: String(error),
        },
      ],
    };
  }
}
