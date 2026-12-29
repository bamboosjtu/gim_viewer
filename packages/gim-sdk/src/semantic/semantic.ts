/** Format-neutral semantic capability. Identity and ownership are decided here. */
export { normalizeEngineeringModel } from "./normalize.js";
export { bestBrowseClass, type BrowseHints } from "./browseClassification.js";
export type {
  ObjectEvidence,
  EngineeringSnapshot,
  SourceMembership,
  ObjectInterpretation,
} from "./types.js";

export * from "./evidence.js";

export * from "./types.js";

export * from "./validate.js";
