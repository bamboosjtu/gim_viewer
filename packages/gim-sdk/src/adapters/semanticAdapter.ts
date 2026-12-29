import type { EngineeringSources } from "../source/buildSources.js";
import { engineeringSourceRecords } from "../source/sourceGraph.js";
import { ENGINEERING_RECOGNITION_VERSION } from "./recognizeSource.js";
import { engineeringObjectEvidence } from "./objectEvidence.js";
import { supplyBrowseHints } from "./browseHints.js";
import {
  normalizeEngineeringModel,
  type EngineeringSnapshot,
} from "../semantic/semantic.js";

/** Adapt format evidence once; source collection never invokes normalization. */
export function normalizeEngineeringSources(
  scope: string,
  sources: EngineeringSources,
): EngineeringSnapshot {
  const records = engineeringSourceRecords(sources.graph, sources.ifcRecords);
  const snapshot = normalizeEngineeringModel(
    scope,
    engineeringObjectEvidence(sources.graph, records, sources.ifcMatches),
    sources.graph.aliases,
  );
  supplyBrowseHints(snapshot, sources, records);
  return {
    ...snapshot,
    rulesVersion: ENGINEERING_RECOGNITION_VERSION,
    evidenceBinding: { scope },
  };
}

export {
  toObjectEvidence,
  ENGINEERING_RECOGNITION_VERSION,
  ENGINEERING_EVIDENCE_FIELDS,
} from "./recognizeSource.js";
export type { SourceRecord, SourceProperty } from "../shared/sourceRecord.js";

export { engineeringInventory } from "./engineeringInventory.js";
