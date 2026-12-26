import type { SourceMatrixDecoder } from "./sourceMatrix.js";
import type { ParseDiagnostic } from "./types.js";

export type { MatrixLayout } from "./sourceMatrix.js";

const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
export function xmlModNumber(value: string | undefined): number {
  const text = value?.trim();
  return text && decimal.test(text) ? Number(text) : NaN;
}

export function parseXmlModEntityId(
  value: string | undefined,
): number | undefined {
  const text = value?.trim() ?? "";
  if (!/^\d+$/.test(text)) return undefined;
  const id = Number(text);
  return Number.isSafeInteger(id) ? id : undefined;
}

export function decodeXmlModMatrix(
  rawValue: string | undefined,
  decoder: SourceMatrixDecoder,
): {
  matrix: number[];
  diagnostic?: ParseDiagnostic;
  rawValue?: string;
} {
  const identity = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  if (rawValue === undefined) return { matrix: identity() };
  const values = rawValue.split(",").map(xmlModNumber);
  let message =
    "TransformMatrix must contain exactly 16 complete finite numbers";
  if (values.length === 16 && values.every(Number.isFinite)) {
    const matrix = decoder.decode(values);
    if (matrix) return { matrix };
    message = "TransformMatrix is not a usable affine placement";
  }
  return {
    matrix: identity(),
    rawValue,
    diagnostic: { severity: "warning", code: "invalid-source-matrix", message },
  };
}
