import { usedHierarchy } from "./adapters/modelHierarchy.js";
import {
  evaluatePresence,
  evaluatorVersion,
  profiles,
} from "@gim/validate-core";
import { protocolVersion, readerVersion } from "./readers/process.js";

// Walk only report links. Shared evidence remains indexed once even for many failed entities.
function issueEvidence(project, evaluation) {
  const locations = new Set(),
    references = new Set(),
    scopes = new Set(),
    diagnostics = new Set();
  const tables = new Map([
    [references, new Map(project.references.map((r) => [r.referenceId, r]))],
    [scopes, new Map(project.scopeCoverage.map((r) => [r.scopeId, r]))],
    [
      diagnostics,
      new Map(evaluation.diagnostics.map((r) => [r.diagnosticId, r])),
    ],
  ]);
  const queue = [];
  function add(set, ids) {
    for (const id of ids ?? [])
      if (!set.has(id)) {
        set.add(id);
        if (tables.has(set)) queue.push([set, id]);
      }
  }
  const link = (row) => {
    add(locations, row.locationIds);
    add(references, row.referenceIds);
    add(scopes, row.scopeIds);
    add(diagnostics, row.diagnosticIds);
  };
  add(
    diagnostics,
    evaluation.diagnostics.map((d) => d.diagnosticId),
  );
  for (const item of evaluation.valueReview?.rows ?? [])
    locations.add(item.locationId);
  for (const review of evaluation.applicability?.rows ?? [])
    for (const item of review.evidence) locations.add(item.locationId);
  for (const row of evaluation.componentReview?.rows ?? []) {
    add(locations, row.roleLocationIds);
    for (const field of row.preview?.fields ?? [])
      add(locations, field.locationIds);
  }
  for (const e of evaluation.failedEntities) {
    add(locations, e.identity.locationIds);
    for (const issue of e.issues) {
      link(issue);
      add(
        locations,
        issue.evidence.map((x) => x.locationId),
      );
    }
  }
  for (let i = 0; i < queue.length; i++) {
    const [set, id] = queue[i],
      row = tables.get(set).get(id);
    if (!row) throw Error("缺少问题证据关联 " + id);
    link(row);
    if (set === references)
      add(locations, [row.fromLocationId, ...row.toLocationIds]);
  }
  return {
    locations: project.locations.filter((r) => locations.has(r.locationId)),
    references: project.references.filter((r) => references.has(r.referenceId)),
    diagnostics: evaluation.diagnostics,
    scopeCoverage: project.scopeCoverage.filter((r) => scopes.has(r.scopeId)),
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
    pendingCount: project.pending.length,
    ...(project.lineRecognition
      ? { lineRecognition: project.lineRecognition }
      : {}),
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
    ...(project.ifcProvider ? { ifcProvider: project.ifcProvider } : {}),
    runStatus: q.runStatus,
    summary: q.summary,
    ...(q.componentReview ? { componentReview: q.componentReview } : {}),
    ...(q.valueReview ? { valueReview: q.valueReview } : {}),
    ...(q.applicability ? { applicability: q.applicability } : {}),
    ...issueEvidence(project, q),
    failedEntities: q.failedEntities,
    modelHierarchy: usedHierarchy(project, q.failedEntities),
  };
}
export function exitStatus(report) {
  if (report.runStatus === "FAILED") return 2;
  if (report.runStatus === "PARTIAL") return 3;
  return report.summary.failedEntityCount ? 1 : 0;
}
