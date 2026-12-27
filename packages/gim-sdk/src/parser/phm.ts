/**
 * PHM (Physical Model / Assembly) parser.
 *
 * PHM is KEY=VALUE text. SOLIDSn and SOLIDMODELn each pair with
 * TRANSFORMMATRIXn / COLORn by index. A missing or invalid matrix falls back to
 * identity; nested PHM traversal belongs to the caller.
 */
import type {
  PhmDocument,
  PhmSolidModelEntry,
  XmlModColor,
} from "@gim/gim-primitives/geometry/ir.js";
import { parseBoundedCount } from "@gim/gim-primitives/parserLimits.js";
import {
  parseSourceDocument,
  sourceConflicts,
  sourceDiagnostic,
  sourceScalar,
} from "@gim/gim-primitives/sourceDocument.js";
import {
  SourceMatrixDecoder,
  type SourceMatrixPolicy,
} from "./sourceMatrix.js";
import { isGimEmptyValue } from "./values.js";

import type { ParseResult } from "./types.js";
import {
  fromSourceDiagnostic,
  malformedLineDiagnostic,
  parseStatus,
} from "./diagnostics.js";
const IDENTITY_MATRIX: number[] = [
  1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
];

export function parsePhm(
  text: string,
  phmPath: string,
  policy?: SourceMatrixPolicy,
): PhmDocument {
  const decoder = new SourceMatrixDecoder(policy);
  const doc = parseSourceDocument(phmPath, text),
    sourceDiagnostics = sourceConflicts(doc);
  const solidModels: PhmSolidModelEntry[] = [];
  for (const [group, reference, block] of [
    ["SOLIDS", "SOLIDS", "phm-solids"],
    ["SOLIDMODELS", "SOLIDMODEL", "phm-models"],
  ] as const) {
    const count = parseBoundedCount(
      sourceScalar(doc, group + ".NUM").value,
      group + ".NUM",
    );
    for (let i = 0; i < count; i++) {
      const path = sourceScalar(doc, reference + i, block);
      if (path.status !== "resolved" || isGimEmptyValue(path.value)) continue;
      const placement = sourceScalar(doc, "TRANSFORMMATRIX" + i, block),
        color = sourceScalar(doc, "COLOR" + i, block);
      let matrix = [...IDENTITY_MATRIX];
      if (placement.fields.length && placement.status !== "ambiguous") {
        const values = decoder.read(placement.value);
        if (values) matrix = values;
        else
          sourceDiagnostics.push(
            sourceDiagnostic(
              doc,
              "TRANSFORMMATRIX" + i,
              placement.fields,
              "invalid-source-matrix",
            ),
          );
      }
      solidModels.push({
        solidModelPath: path.value,
        sourceSlot: reference + i,
        transformMatrix: matrix,
        color: parseColor(color.value),
      });
    }
  }
  decoder.finish();
  return {
    phmPath,
    solidModels,
    malformedLineCount: doc.malformedLineCount,
    ...(doc.firstMalformedLine === undefined
      ? {}
      : { firstMalformedLine: doc.firstMalformedLine }),
    isEmpty: solidModels.length === 0,
    colorMaxA: solidModels.reduce(
      (max, row) => Math.max(max, row.color?.a ?? 0),
      0,
    ),
    ...(sourceDiagnostics.length ? { sourceDiagnostics } : {}),
  };
}

function parseColor(raw: string | undefined): XmlModColor | undefined {
  if (typeof raw !== "string" || isGimEmptyValue(raw)) return undefined;
  const parts = raw.split(",").map((s) => s.trim());
  if (parts.length !== 4) return undefined;
  const [r, g, b, a] = parts.map((p) => parseInt(p, 10));
  if ([r, g, b, a].some((n) => Number.isNaN(n))) return undefined;
  if (r < 0 || r > 255 || g < 0 || g > 255 || b < 0 || b > 255)
    return undefined;
  if (a < 0 || a > 255) return undefined;
  return { r, g, b, a };
}

/** Unified diagnostic envelope for new Browser/Validate consumers. */
export function parsePhmResult(
  text: string,
  phmPath: string,
  policy?: SourceMatrixPolicy,
): ParseResult<PhmDocument> {
  const value = parsePhm(text, phmPath, policy);
  const diagnostics = [
    ...(value.sourceDiagnostics ?? []).map(fromSourceDiagnostic),
    ...(value.malformedLineCount
      ? [
          malformedLineDiagnostic(
            phmPath,
            "phm-malformed-line",
            value.malformedLineCount,
            value.firstMalformedLine,
          ),
        ]
      : []),
  ];
  return {
    value,
    diagnostics,
    status: parseStatus(diagnostics, !value.isEmpty),
  };
}
