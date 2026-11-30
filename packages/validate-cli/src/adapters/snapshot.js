import { createHash } from "node:crypto";
export const key = (...parts) => JSON.stringify(parts);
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
    representations: [],
    references: [],
    locations: [],
    scopeCoverage: [],
    diagnostics: [],
    unidentifiedSourceIds: [],
    unidentifiedEntities: [],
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
  diagnostic(code, message, scope, locationIds = [], referenceIds = []) {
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
      severity: "warning",
      scopeIds: scope ? [scope.scopeId] : [],
      locationIds,
      referenceIds,
    });
    return diagnosticId;
  }
  reference(
    sourceId,
    path,
    field,
    rawValue,
    candidates,
    line,
    scope,
    resolution,
  ) {
    const fromLocationId = this.locate(sourceId, path, {
      kind: "record",
      field,
      ...(line ? { line } : {}),
    });
    const toLocationIds = resolution
      ? resolution.candidates.map(({ path, object }) =>
          object
            ? this.locate(
                "ifc:" + JSON.stringify([object.modelId, object.expressId]),
                path,
                {
                  kind: "ifc",
                  modelId: object.modelId,
                  expressId: object.expressId,
                  globalId: object.globalId,
                },
              )
            : this.locate(path, path, { kind: "file" }),
        )
      : candidates.map((p) => this.locate(p, p, { kind: "file" }));
    const status =
      resolution?.status ??
      (candidates.length === 1
        ? "resolved"
        : candidates.length
          ? "ambiguous"
          : "missing");
    const referenceId = link(fromLocationId, field, rawValue);
    if (!scope.referenceIds.includes(referenceId)) {
      this.project.references.push({
        referenceId,
        fromLocationId,
        field,
        rawValue,
        status,
        toLocationIds,
      });
      scope.referenceIds.push(referenceId);
      if (status !== "resolved")
        this.diagnostic(
          "reference-" + status,
          field + " " + status,
          scope,
          [fromLocationId],
          [referenceId],
        );
    }
    return referenceId;
  }
}
