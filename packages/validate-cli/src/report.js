import { usedHierarchy } from "./adapters/modelHierarchy.js";
import {
  evaluatePresence,
  evaluatorVersion,
  profiles,
} from "@gim/validate-core";
import { protocolVersion, readerVersion } from "./readers/process.js";

// Only attach the locations and readable attribute scopes of actual violations.
function issueEvidence(project, entities) {
  const locations = new Set(),
    scopes = new Set();
  for (const entity of entities) {
    for (const id of entity.identity.locationIds) locations.add(id);
    for (const issue of entity.issues) {
      for (const e of issue.evidence) locations.add(e.locationId);
      for (const id of issue.scopeIds) scopes.add(id);
    }
  }
  return {
    locations: project.locations.filter((r) => locations.has(r.locationId)),
    scopeCoverage: project.scopeCoverage
      .filter((r) => scopes.has(r.scopeId))
      .map(({ scopeId, sourceId, sourcePath, carrier, selector }) => ({
        scopeId,
        sourceId,
        sourcePath,
        carrier,
        selector,
      })),
  };
}
export function makeReport(project, options) {
  const { recognitionVersion } = project;
  if (typeof recognitionVersion !== "string" || !recognitionVersion.trim())
    throw Error("缺少实体清单识别版本，请重新生成实体清单");
  const q = evaluatePresence(
    project,
    typeof options.scope === "string"
      ? { ...options, scope: profiles.find((p) => p.id === options.scope) }
      : options,
  );
  const deliveryProfile = q.profile
    ? {
        id: q.profile.id,
        edition: q.profile.edition,
        fingerprint: q.profileFingerprint,
      }
    : null;
  return {
    schemaVersion: 1,
    addressContract: { version: "gim-address-v1", sdkVersion: GIM_SDK_VERSION },
    reportProfile: "local-issues",
    runId: project.runId,
    input: project.input,
    ruleSet: { edition: "v1", version: "v1", fingerprint: q.ruleFingerprint },
    recognitionVersion,
    assessment: "attribute-presence",
    evaluatorVersion,
    readerVersion,
    protocolVersion,
    catalogFingerprint: q.catalogFingerprint,
    context: {
      discipline: project.context.discipline ?? q.profile?.discipline,
      defaults: project.context.defaults ?? project.context,
      deliveryProfile,
      filters: q.filters,
    },
    runStatus: q.runStatus,
    verdict: q.verdict,
    summary: q.summary,
    ...issueEvidence(project, q.failedEntities),
    failedEntities: q.failedEntities,
    modelHierarchy: usedHierarchy(project, q.failedEntities),
  };
}
export function exitStatus(report) {
  if (report.runStatus !== "COMPLETE") return 2;
  return report.failedEntities.length ? 1 : 0;
}
