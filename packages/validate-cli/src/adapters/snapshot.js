import { createHash } from "node:crypto";
const key = (...parts) => JSON.stringify(parts);
export function snapshot(input, context) {
  return {
    schemaVersion: 1,
    input,
    context: {
      ...context,
      objectContexts: [...(context.objectContexts ?? [])],
    },
    entities: [],
    relations: [],
    attributes: [],
    references: [],
    locations: [],
    scopeCoverage: [],
    diagnostics: [],
  };
}
// Report-local links are opaque. Original source IDs, paths and addresses stay in their rows.
const link = (...parts) =>
  createHash("sha256")
    .update(key(...parts))
    .digest("base64url");
export class EvidenceBuilder {
  locations = new Map();
  scopes = new Map();
  constructor(project) {
    this.project = project;
  }
  locate(sourceId, path, address) {
    const locationId = link(sourceId, path, address);
    if (!this.locations.has(locationId)) {
      const row = {
        locationId,
        sourceId,
        path,
        carrier: path.split(".").pop().toUpperCase(),
        address,
      };
      this.project.locations.push(row);
      this.locations.set(locationId, row);
    }
    return locationId;
  }
  scope(sourceId, path, section, readStatus, parseStatus, entityId, selector) {
    const id = selector
      ? link(sourceId, path, section, selector)
      : link(sourceId, path, section);
    let scope = this.scopes.get(id);
    if (!scope) {
      scope = {
        scopeId: id,
        sourceId,
        sourcePath: path,
        carrier: path.split(".").pop().toUpperCase(),
        selector: { section, ...selector },
        readStatus,
        parseStatus,
        referencesComplete: true,
        referenceIds: [],
        diagnosticIds: [],
        entityIds: [],
      };
      this.scopes.set(id, scope);
      this.project.scopeCoverage.push(scope);
    }
    if (entityId && !scope.entityIds.includes(entityId))
      scope.entityIds.push(entityId);
    return scope;
  }
  diagnostic(
    code,
    message,
    scope,
    locationIds = [],
    referenceIds = [],
    severity = "warning",
  ) {
    const diagnosticId = link(
      code,
      scope?.scopeId ?? "",
      locationIds,
      referenceIds,
      message,
    );
    if (scope?.diagnosticIds.includes(diagnosticId)) return diagnosticId;
    scope?.diagnosticIds.push(diagnosticId);
    this.project.diagnostics.push({
      diagnosticId,
      code,
      message,
      severity,
      scopeIds: scope ? [scope.scopeId] : [],
      locationIds,
      referenceIds,
    });
    return diagnosticId;
  }
}
