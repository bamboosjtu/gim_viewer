/** DEV references and matrices use block-local slots; source rows are never overwritten. */
import type {
  DevDocument,
  DevSolidModelEntry,
  DevSubDeviceEntry,
} from "@gim/gim-primitives/geometry/ir.js";
import { parseBoundedCount } from "@gim/gim-primitives/parserLimits.js";
import {
  parseSourceDocument,
  sourceDiagnostic,
  sourceReferenceFields,
  sourceScalar,
  type SourceDiagnostic,
  type SourceDocument,
  type SourceField,
} from "@gim/gim-primitives/sourceDocument.js";
import {
  SourceMatrixDecoder,
  type SourceMatrixPolicy,
} from "./sourceMatrix.js";
import type { ParseResult } from "./types.js";
import {
  fromSourceDiagnostic,
  malformedLineDiagnostic,
  parseStatus,
} from "./diagnostics.js";
import { isGimEmptyValue } from "./values.js";

const identity = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export function parseDev(
  text: string,
  devPath: string,
  policy?: SourceMatrixPolicy,
): DevDocument {
  const decoder = new SourceMatrixDecoder(policy);
  const doc = parseSourceDocument(devPath, text),
    value = parseDevDocument(doc, decoder);
  return {
    ...value,
    malformedLineCount: doc.malformedLineCount,
    ...(doc.firstMalformedLine === undefined
      ? {}
      : { firstMalformedLine: doc.firstMalformedLine }),
  };
}

function devMatrixReader(
  doc: SourceDocument,
  decoder: SourceMatrixDecoder,
  diagnostics: SourceDiagnostic[],
) {
  return (index: number, block: "solid" | "sub"): number[] => {
    const key = `TRANSFORMMATRIX${index}`,
      result = sourceScalar(doc, key, block);
    if (result.status === "ambiguous") {
      diagnostics.push(sourceDiagnostic(doc, key, result.fields));
      return identity();
    }
    if (result.status === "empty") {
      if (result.fields.length)
        diagnostics.push(
          sourceDiagnostic(doc, key, result.fields, "invalid-source-matrix"),
        );
      return identity();
    }
    const values = decoder.read(result.value);
    if (values) return values;
    diagnostics.push(
      sourceDiagnostic(doc, key, result.fields, "invalid-source-matrix"),
    );
    return identity();
  };
}

/** Project DEV slots from the lossless document; block spelling stays on its fields. */
function parseDevDocument(
  doc: SourceDocument,
  decoder: SourceMatrixDecoder,
): DevDocument {
  const diagnostics: SourceDiagnostic[] = [];
  const ambiguous = (key: string, fields: readonly SourceField[]) =>
    diagnostics.push(sourceDiagnostic(doc, key, fields));
  const scalar = (key: string) => {
    const result = sourceScalar(doc, key);
    if (result.status === "ambiguous") ambiguous(key, result.fields);
    return isGimEmptyValue(result.value) ? "" : result.value;
  };
  const solidCount = parseBoundedCount(
    scalar("SOLIDMODELS.NUM"),
    "SOLIDMODELS.NUM",
  );
  const subCount = parseBoundedCount(
    scalar("SUBDEVICES.NUM"),
    "SUBDEVICES.NUM",
  );
  const matrix = devMatrixReader(doc, decoder, diagnostics);
  const solidSlots: Array<DevSolidModelEntry | undefined> = [],
    subSlots: Array<DevSubDeviceEntry | undefined> = [];
  for (const field of sourceReferenceFields(
    doc,
    /^(?:SOLIDMODEL|SUBDEVICE)\d+$/,
    ambiguous,
  )) {
    const key = field.keys[0].toUpperCase(),
      index = Number(key.match(/\d+$/)![0]);
    if (isGimEmptyValue(field.value)) continue;
    if (key.startsWith("SOLIDMODEL") && index < solidCount)
      solidSlots[index] = {
        solidModelPath: field.value,
        sourceSlot: key,
        transformMatrix: matrix(index, "solid"),
      };
    if (key.startsWith("SUBDEVICE") && index < subCount)
      subSlots[index] = {
        sourceIndex: index,
        devPath: field.value,
        transformMatrix: matrix(index, "sub"),
      };
  }
  decoder.finish();
  const solidModels = solidSlots.filter(
    (entry): entry is DevSolidModelEntry => entry !== undefined,
  );
  const subDevices = subSlots.filter(
    (entry): entry is DevSubDeviceEntry => entry !== undefined,
  );
  const baseFamily = scalar("BASEFAMILY") || scalar("BASEFAMILYPOINTER");
  const type = scalar("TYPE") || scalar("DEVICETYPE"),
    symbolName = scalar("SYMBOLNAME");
  return {
    devPath: doc.path,
    baseFamily,
    type,
    symbolName,
    solidModels,
    subDevices,
    isEmpty: solidModels.length === 0 && subDevices.length === 0,
    ...(diagnostics.length ? { sourceDiagnostics: diagnostics } : {}),
  };
}

/** Unified diagnostic envelope for new Browser/Validate consumers. */
export function parseDevResult(
  text: string,
  devPath: string,
  policy?: SourceMatrixPolicy,
): ParseResult<DevDocument> {
  const value = parseDev(text, devPath, policy);
  const hasValue =
    !value.isEmpty ||
    Boolean(value.type || value.baseFamily || value.symbolName);
  const diagnostics = [
    ...(value.sourceDiagnostics ?? []).map(fromSourceDiagnostic),
    ...(value.malformedLineCount
      ? [
          malformedLineDiagnostic(
            devPath,
            "dev-malformed-line",
            value.malformedLineCount,
            value.firstMalformedLine,
          ),
        ]
      : []),
  ];
  return {
    value,
    diagnostics,
    status: parseStatus(diagnostics, hasValue),
  };
}
