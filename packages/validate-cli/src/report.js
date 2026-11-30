import { evaluateProject, evaluatorVersion } from "@gim/validate-core";
import { protocolVersion, readerVersion } from "./readers/process.js";

function scopeCounts(scopes) {
  const rows = new Map();
  for (const { carrier, readStatus, parseStatus } of scopes) {
    const key = JSON.stringify([carrier, readStatus, parseStatus]);
    const row = rows.get(key) ?? { carrier, readStatus, parseStatus, count: 0 };
    row.count++;
    rows.set(key, row);
  }
  return [...rows.values()];
}
export function makeReport(project, options) {
  const q = evaluateProject(project, options);
  const deliveryProfile = q.profile
    ? {
        id: q.profile.id,
        edition: q.profile.edition,
        fingerprint: q.profileFingerprint,
      }
    : null;
  // The report keeps every finding, diagnostic, scope and reference, and their complete location closure.
  const usedLocations = new Set();
  for (const result of q.results)
    for (const e of result.evidence) usedLocations.add(e.locationId);
  for (const d of q.diagnostics)
    for (const id of d.locationIds) usedLocations.add(id);
  for (const r of project.references) {
    usedLocations.add(r.fromLocationId);
    for (const id of r.toLocationIds) usedLocations.add(id);
  }
  return {
    schemaVersion: 1,
    addressContract: { version: "gim-address-v1", sdkVersion: GIM_SDK_VERSION },
    reportProfile: "local-full",
    runId: project.runId,
    input: project.input,
    ruleSet: { edition: "v1", version: "v1", fingerprint: q.ruleFingerprint },
    evaluatorVersion,
    readerVersion,
    protocolVersion,
    catalogFingerprint: q.catalogFingerprint,
    context: {
      defaults: project.context.defaults ?? project.context,
      deliveryProfile,
      filters: q.filters,
    },
    ...(project.ifcProvider ? { ifcProvider: project.ifcProvider } : {}),
    runStatus: q.runStatus,
    summary: q.summary,
    coverage: {
      ...q.coverage,
      scopeCounts: scopeCounts(project.scopeCoverage),
    },
    locations: project.locations.filter((l) => usedLocations.has(l.locationId)),
    references: project.references,
    scopeCoverage: project.scopeCoverage,
    diagnostics: q.diagnostics,
    results: q.results,
  };
}
export function exitStatus(report) {
  if (report.summary.byStatus.FAIL) return 1;
  if (report.runStatus === "PARTIAL" || report.summary.qualityStatus !== "PASS")
    return 3;
  const c = report.coverage;
  return c.unidentifiedSourceIds.length ||
    c.incompleteScopeIds.length ||
    c.unsupportedTypeDimensions.length ||
    c.deferredAttributeRequirements?.length
    ? 3
    : 0;
}
