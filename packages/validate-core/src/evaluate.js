import { EntityAssessment } from "./entityAssessment.js";
import { catalog, types, validateCatalog } from "./catalog.js";
import { evaluateObservation } from "./checks.js";
import { applicability } from "./applicability.js";
import { contextIndex, contextValues } from "./context.js";
import { evidenceIndex, observations } from "./evidence.js";
import { fingerprint, resultIdentity } from "./identity.js";
import { deferredAttributes } from "./attributeCatalog.js";

export const evaluatorVersion = "1.0.1";

const statuses = ["PASS", "FAIL", "NOT_APPLICABLE", "NEEDS_REVIEW"];
const counts = () => Object.fromEntries(statuses.map((s) => [s, 0]));
const unique = (list) => [...new Set(list)].sort();
const grouping = (...parts) => JSON.stringify(parts);

export function summarize(results) {
  const byStatus = counts(),
    groups = new Map(),
    entities = new Map();
  for (const row of results) {
    byStatus[row.status]++;
    const key = grouping(row.entityTypeId, row.dimension);
    const group = groups.get(key) ?? {
      entityTypeId: row.entityTypeId,
      dimension: row.dimension,
      byStatus: counts(),
    };
    group.byStatus[row.status]++;
    if (row.target) {
      const id = grouping(row.entityTypeId, row.target.level, row.target.id);
      const entry = entities.get(id) ?? {
        entityId: row.target.id,
        entityTypeId: row.entityTypeId,
        level: row.target.level,
        name: row.target.name,
        attribute: counts(),
        geometry: counts(),
      };
      entry[row.dimension][row.status]++;
      entities.set(id, entry);
    }
    groups.set(key, group);
  }
  let qualityStatus = "NEEDS_REVIEW";
  if (byStatus.FAIL) qualityStatus = "HAS_FAILURES";
  else if (byStatus.PASS)
    qualityStatus = byStatus.NEEDS_REVIEW ? "MIXED" : "PASS";
  return {
    qualityStatus,
    byStatus,
    byTypeDimension: [...groups.values()],
    byEntity: [...entities.values()],
  };
}
function targetContexts(entity, resolve) {
  const groups = new Map();
  const devices =
    entity.level === "template" && entity.devices.length
      ? entity.devices
      : [undefined];
  for (const device of devices) {
    const context = resolve(entity, device?.id),
      signature = JSON.stringify(contextValues(context));
    const g = groups.get(signature) ?? {
      context,
      target: { ...entity, devices: device ? [] : entity.devices },
    };
    if (device) g.target.devices.push(device);
    groups.set(signature, g);
  }
  return [...groups.values()];
}
function explain(status, obs, rule) {
  if (obs.reason) return obs.reason;
  if (obs.state === "ambiguous") return "来源值存在多个候选";
  if (obs.state === "unavailable") return "缺少适用载体的完整证据";
  if (status === "NEEDS_REVIEW") return rule.reviewNote || "当前证据不足";
  if (status === "NOT_APPLICABLE") return "当前范围免检或未填写选填值";
  if (status === "FAIL") return rule.expected + "，已观察到不满足要求";
  return rule.expected + "，已有来源证据";
}
function recordDiagnostics(state, rule, target, obs, status, applicable) {
  const diagnosticIds = [];
  // Only link the failed reference actually required by this assertion.
  const references = new Set(obs.referenceIds ?? []);
  for (const scope of obs.scopes)
    for (const id of scope.diagnosticIds) {
      const d = state.diagnostics.get(id);
      if (
        status === "NEEDS_REVIEW" &&
        d?.referenceIds.some((ref) => references.has(ref)) &&
        !diagnosticIds.includes(id)
      )
        diagnosticIds.push(id);
    }
  if (
    (obs.state === "unavailable" && obs.collectionGap !== false) ||
    (applicable === "APPLICABLE" &&
      obs.complete === false &&
      status === "NEEDS_REVIEW")
  ) {
    state.partial = true;
    for (const s of obs.scopes)
      if (
        s.readStatus !== "complete" ||
        s.parseStatus !== "ok" ||
        !s.referencesComplete
      )
        state.incomplete.add(s.scopeId);
    if (!diagnosticIds.length) {
      const diagnosticId = grouping(
        "insufficient-evidence",
        target.id,
        rule.ruleId,
      );
      diagnosticIds.push(diagnosticId);
      if (!state.diagnostics.has(diagnosticId))
        state.diagnostics.set(diagnosticId, {
          diagnosticId,
          code: "insufficient-evidence",
          severity: "warning",
          message: "所需来源范围未完整取证",
          scopeIds: unique(obs.scopes.map((s) => s.scopeId)),
          locationIds: obs.evidence.map((e) => e.locationId),
          referenceIds: obs.referenceIds ?? [],
        });
    }
  }
  return diagnosticIds;
}
function assess(state, rule, target, context) {
  const raw = contextValues(context);
  const applicable = applicability(
    rule,
    {
      stage: context.stage.value,
      modelType: context.modelType.value,
      conditions: raw.conditions,
    },
    state.profile,
  );
  const resolved =
    applicable === "APPLICABLE"
      ? observations(state.index, target, rule)
      : [{ state: "context", scopes: [], evidence: [], raw: null }];
  if (state.entityAssessment)
    return state.entityAssessment.assess(
      rule,
      target,
      context,
      applicable,
      resolved,
      raw.conditions,
    );
  const contextKey = fingerprint(raw);
  for (const obs of resolved) {
    const status =
      applicable === "APPLICABLE"
        ? evaluateObservation(rule, obs, raw.conditions)
        : applicable;
    const resultId = resultIdentity(
      state.environment,
      rule,
      target,
      contextKey,
      obs.recordAddress,
    );
    if (state.rows.has(resultId))
      throw new Error("Duplicate validation target: " + resultId);
    const diagnosticIds = recordDiagnostics(
      state,
      rule,
      target,
      obs,
      status,
      applicable,
    );
    const reason =
      applicable === "APPLICABLE"
        ? explain(status, obs, rule)
        : applicable === "NOT_APPLICABLE"
          ? "当前对象或交付范围不适用"
          : "适用条件未知或冲突";
    state.rows.set(resultId, {
      resultId,
      ruleId: rule.ruleId,
      entityTypeId: target.entityTypeId,
      target,
      dimension: rule.dimension,
      item: rule.item,
      status,
      severity:
        status === "FAIL"
          ? "error"
          : status === "NEEDS_REVIEW"
            ? "warning"
            : "info",
      effectiveContext: context,
      expected: rule.expected,
      actual: obs.raw ?? null,
      reason,
      sourceRef: rule.sourceRef,
      evidence: obs.evidence,
      scopeIds: unique(obs.scopes.map((s) => s.scopeId)),
      diagnosticIds,
      referenceIds: obs.referenceIds ?? [],
    });
  }
}

function prepareEvaluation(project, options) {
  const bundle = options.catalog ?? catalog;
  const { dispatchRules: rules, profileIndex } = validateCatalog(bundle);
  const profile =
    typeof options.scope === "string"
      ? profileIndex.get(options.scope)
      : options.scope;
  if (options.scope && !profile)
    throw new Error("Unknown delivery profile: " + options.scope);
  const filters = options.filters ?? {},
    allowedTypes = new Set(filters.entityTypes ?? []),
    dims = filters.dimensions ?? ["attribute", "geometry"];
  const byTarget = new Map(),
    catalogFingerprint = fingerprint(types),
    ruleFingerprint = fingerprint(bundle);
  const profileFingerprint = profile ? fingerprint(profile) : null;
  const environment = [
    project.input.sha256,
    project.input.magic,
    catalogFingerprint,
    ruleFingerprint,
    evaluatorVersion,
    "gim-address-v1",
    profileFingerprint,
  ];
  for (const rule of rules) {
    const key = grouping(rule.discipline, rule.entityTypeId, rule.targetLevel);
    const bucket = byTarget.get(key) ?? [];
    bucket.push(rule);
    byTarget.set(key, bucket);
  }
  const state = {
    index: evidenceIndex(project),
    rows: new Map(),
    incomplete: new Set(
      project.scopeCoverage
        .filter((s) => s.collectionRequired)
        .map((s) => s.scopeId),
    ),
    diagnostics: new Map(project.diagnostics.map((d) => [d.diagnosticId, d])),
    profile,
    environment,
    partial: project.scopeCoverage.some((s) => s.collectionRequired),
  };
  const metadata = {
    catalogFingerprint,
    ruleFingerprint,
    profileFingerprint,
    profile,
    filters: { entityTypes: [...allowedTypes], dimensions: dims },
  };
  return { state, metadata, allowedTypes, dims, byTarget };
}

/** Per-rule observations, including PASS and inapplicable rules, for evidence analysis. */
export function evaluateProject(project, options = {}) {
  const { state, metadata, allowedTypes, dims, byTarget } = prepareEvaluation(
    project,
    options,
  );
  const { missing, checked } = runRules(
    project,
    byTarget,
    allowedTypes,
    dims,
    state,
  );
  return ruleEvaluation(project, state, {
    ...metadata,
    missing,
    checked,
    dims,
    allowedTypes,
    customCatalog: !!options.catalog,
  });
}

/** Roll up deep rule findings to entity owners for the local-issues report. */
export function evaluateEntityIssues(project, options = {}) {
  const { state, metadata, allowedTypes, dims, byTarget } = prepareEvaluation(
    project,
    options,
  );
  state.entityAssessment = new EntityAssessment(
    project,
    metadata.profile,
    metadata.filters,
    !!options.catalog,
  );
  state.entityAssessment.refs = state.index.refs;
  for (const entity of project.unidentifiedEntities ?? [])
    state.entityAssessment.admit(entity);
  runRules(project, byTarget, allowedTypes, dims, state);
  return entityEvaluation(state, metadata);
}

function entityEvaluation(state, metadata) {
  const { unbound, ...result } = state.entityAssessment.finish();
  return {
    ...result,
    ...metadata,
    diagnostics: [...state.diagnostics.values(), ...unbound],
  };
}
function ruleEvaluation(
  project,
  state,
  {
    missing,
    checked,
    dims,
    allowedTypes,
    catalogFingerprint,
    ruleFingerprint,
    profileFingerprint,
    profile,
    customCatalog,
  },
) {
  const results = [...state.rows.values()].sort((a, b) =>
    a.resultId < b.resultId ? -1 : a.resultId > b.resultId ? 1 : 0,
  );
  return {
    results,
    summary: summarize(results),
    runStatus: state.partial ? "PARTIAL" : "COMPLETE",
    diagnostics: [...state.diagnostics.values()],
    coverage: {
      checkedTargetIds: unique(checked),
      unidentifiedSourceIds: allowedTypes.size
        ? []
        : unique(project.unidentifiedSourceIds),
      unsupportedTypeDimensions: [...missing.values()],
      incompleteScopeIds: unique(state.incomplete),
      ...(dims.includes("attribute") && !customCatalog
        ? {
            deferredAttributeRequirements: deferredAttributes(
              project.entities
                .filter(
                  (entity) =>
                    entity.entityTypeId &&
                    (!allowedTypes.size ||
                      allowedTypes.has(entity.entityTypeId)),
                )
                .map((entity) => entity.entityTypeId),
            ),
          }
        : {}),
    },
    catalogFingerprint,
    ruleFingerprint,
    profileFingerprint,
    profile,
    filters: { entityTypes: [...allowedTypes], dimensions: dims },
  };
}

function runRules(project, byTarget, allowedTypes, dims, state) {
  const resolve = contextIndex(project, state.profile),
    missing = new Map(),
    checked = new Set();
  for (const entity of project.entities) {
    if (state.entityAssessment && !state.entityAssessment.admit(entity))
      continue;
    if (
      !entity.entityTypeId ||
      (allowedTypes.size && !allowedTypes.has(entity.entityTypeId))
    )
      continue;
    const candidates =
      byTarget.get(
        grouping(entity.discipline, entity.entityTypeId, entity.level),
      ) ?? [];
    for (const dim of dims) {
      const selected = candidates.filter(
        (r) =>
          r.dimension === dim &&
          (!r.parentTypeId ||
            entity.devices.some((d) => d.entityTypeId === r.parentTypeId)),
      );
      state.entityAssessment?.coverage(
        entity,
        dim,
        candidates.length > 0,
        selected.length > 0 ||
          !candidates.length ||
          (!candidates.some((r) => r.dimension === dim) &&
            (entity.discipline === "substation"
              ? entity.level === "instance"
              : entity.level === "template")),
      );
      if (!selected.length) {
        missing.set(grouping(entity.entityTypeId, entity.level, dim), {
          entityTypeId: entity.entityTypeId,
          level: entity.level,
          dimension: dim,
        });
        continue;
      }
      checked.add(entity.id);
      for (const { target, context } of targetContexts(entity, resolve))
        for (const rule of selected) assess(state, rule, target, context);
    }
  }
  return { missing, checked };
}
