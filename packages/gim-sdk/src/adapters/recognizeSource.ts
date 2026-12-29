import type { SourceRecord } from "../shared/sourceRecord.js";
import { createValueReader } from "./evidenceReader.js";
import { readMaterialAttachment } from "./materialAttachments.js";
import { readSourceFormatFacts } from "./sourceEvidenceReader.js";
import { resolveObjectEvidence } from "../semantic/recognition/objectEvidenceDecision.js";

export { ENGINEERING_RECOGNITION_VERSION } from "../semantic/recognition/objectEvidenceDecision.js";
export { ENGINEERING_EVIDENCE_FIELDS } from "../shared/recognitionFieldPolicy.js";
export type { SourceRecord, SourceProperty } from "../shared/sourceRecord.js";

interface SourceEvidenceOptions {
  sourceTypesComplete: boolean;
  completeNeutralAssembly: boolean;
}

/** Public adapter entry retained for consumers; implementation lives in Semantic. */
export function adaptSourceEvidence(
  record: SourceRecord,
  options: SourceEvidenceOptions,
): ReturnType<typeof resolveObjectEvidence> {
  const values = createValueReader(record);
  const result = resolveObjectEvidence(
    readSourceFormatFacts(record, options.sourceTypesComplete, values),
    options.completeNeutralAssembly,
  );
  if (record.track === "dev" && !record.attributeOnly)
    readMaterialAttachment(record, result, values);
  return result;
}

export function toObjectEvidence(record: SourceRecord) {
  return adaptSourceEvidence(record, {
    sourceTypesComplete: true,
    completeNeutralAssembly: false,
  });
}
