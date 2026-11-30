import catalog from "../catalog/v1/entity-coverage.json" with { type: "json" };
import { evidenceIndex, observations } from "./evidence.js";
import { fingerprint } from "./identity.js";
import { EntityAssessment } from "./entityAssessment.js";
import { entityKey } from "./entityRollup.js";

const book = "GIM实体属性细度表.xlsx";
const ruleFingerprint = fingerprint(catalog);
const catalogFingerprint = fingerprint(Object.keys(catalog).sort());
export function presenceTargetTypes(stage) {
  return new Set(
    Object.values(catalog)
      .filter((t) => t.requirements.some((r) => r.stages.includes(stage)))
      .map((t) => t.entityTypeId),
  );
}
export const hasAttributeValue = (value) =>
  value != null && (typeof value !== "string" || !!value.trim());

function checkField(state, entity, rule) {
  const [obs] = observations(state.index, entity, {
    ...rule,
    presenceOnly: true,
    dimension: "attribute",
    discipline: entity.discipline,
    targetLevel: entity.level,
    evidenceRequired: {
      carriers: entity.discipline === "line" ? ["FAM"] : ["FAM", "IFC"],
      section: rule.section,
    },
  });
  if (obs.state === "found" && hasAttributeValue(obs.value))
    return { status: "present" };
  if (
    !obs.complete ||
    state.project.blockedOwners?.has(entity.id) ||
    obs.state === "ambiguous"
  )
    return { status: "unknown" };
  const label =
    entity.level === "component" && rule.item.endsWith("／" + rule.key)
      ? rule.key
      : rule.item;
  return {
    status: "missing",
    issue: {
      issueId: fingerprint([entity.id, entity.level, rule.id]),
      failureKind: "RULE_VIOLATION",
      dimension: "attribute",
      item: label,
      message: "缺少属性：" + label,
      ruleId: rule.id,
      sourceRef: { workbook: book, sheet: rule.sheet, row: rule.row },
      expected: "有值",
      actual: null,
      scopeIds: obs.scopes.map((s) => s.scopeId),
      evidence: obs.evidence,
      referenceIds: obs.referenceIds ?? [],
      diagnosticIds: [],
    },
  };
}

function assessEntity(state, e, stage) {
  const parent = state.byId.get(e.ownerId);
  const rules =
    catalog[e.entityTypeId]?.requirements.filter(
      (r) =>
        r.level === e.level &&
        r.stages.includes(stage) &&
        (!r.parentTypeId || r.parentTypeId === parent?.entityTypeId),
    ) ?? [];
  if (!rules.length) return "unchecked";
  const issues = [],
    unknown = [];
  for (const r of rules) {
    const result = checkField(state, e, r);
    if (result.status === "unknown") unknown.push(r.item);
    else state.checked++;
    if (result.issue) issues.push(result.issue);
  }
  if (unknown.length)
    state.diagnostics.push({
      diagnosticId: fingerprint(["source", e.id]),
      code: "attribute-evidence-unavailable",
      severity: "warning",
      message:
        (e.name || e.id) + "：属性来源未完整确认（" + unknown.join("、") + "）",
      entityId: e.id,
      scopeIds: [],
      locationIds: [],
      referenceIds: [],
    });
  if (issues.length) {
    const row = state.descriptions.describe(e, entityKey(e), issues, catalog);
    if (e.name) row.identity.displayName = e.name;
    row.relationships.directParentId = e.parentId ?? null;
    row.relationships.ownerId = e.ownerId ?? null;
    state.failed.push({
      ...row,
      missingAttributes: [...new Set(issues.map((i) => i.item))],
      failureKinds: ["RULE_VIOLATION"],
    });
    state.missing += issues.length;
    return "failed";
  }
  return unknown.length ? "incomplete" : "passed";
}

export function evaluatePresence(
  project,
  { scope: profile, filters = {} } = {},
) {
  const types = new Set(filters.entityTypes ?? []);
  const byId = new Map(project.entities.map((e) => [e.id, e]));
  const state = {
    project,
    byId,
    index: evidenceIndex(project),
    descriptions: new EntityAssessment(project, profile, filters, true),
    checked: 0,
    missing: 0,
    diagnostics: [...project.diagnostics],
    failed: [],
  };
  const counts = { passed: 0, failed: 0, incomplete: 0, unchecked: 0 };
  const stage = project.context.defaults?.stage ?? "preliminary";
  const item = project.context.discipline + ".equipment";
  const active =
    !profile ||
    (profile.includedItems.includes(item) &&
      !profile.excludedItems.includes(item));
  let unidentified = 0;
  for (const e of project.entities) {
    if (types.size && !types.has(e.entityTypeId)) continue;
    if (!e.entityTypeId) unidentified++;
    counts[active ? assessEntity(state, e, stage) : "unchecked"]++;
  }
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return {
    profile,
    profileFingerprint: profile ? fingerprint(profile) : null,
    ruleFingerprint,
    catalogFingerprint,
    filters: { entityTypes: [...types], dimensions: ["attribute"] },
    failedEntities: state.failed,
    diagnostics: state.diagnostics,
    runStatus:
      state.diagnostics.length || !project.inventoryComplete || !state.checked
        ? "PARTIAL"
        : "COMPLETE",
    summary: {
      candidateEntityCount: total,
      identifiedEntityCount: total - unidentified,
      unidentifiedEntityCount: unidentified,
      passedEntityCount: counts.passed,
      failedEntityCount: counts.failed,
      incompleteEntityCount: counts.incomplete,
      uncheckedEntityCount: counts.unchecked,
      issueCount: state.missing,
      checkedRuleCount: state.checked,
      failedRuleCount: state.missing,
    },
  };
}
