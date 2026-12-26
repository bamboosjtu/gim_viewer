import catalog from "../catalog/v1/entity-coverage.json" with { type: "json" };
import { evidenceIndex, attributeObservation } from "./evidence.js";
import { fingerprint } from "./identity.js";
import { EntityDescriptions } from "./entityAssessment.js";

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
function checkField(state, entity, rule) {
  const obs = attributeObservation(state.index, entity, rule);
  if (obs.value !== undefined) return;
  const unavailable =
    !obs.complete || state.project.blockedOwners?.has(entity.id);
  let label = rule.item;
  if (entity.level === "component" && entity.name) {
    const attribute = rule.item.split("／").at(-1);
    label = entity.name + "／" + attribute;
  }
  return {
    issueId: fingerprint([entity.id, entity.level, rule.id]),
    failureKind: unavailable ? "EVIDENCE_UNAVAILABLE" : "RULE_VIOLATION",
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
    ...(entity.level === "component"
      ? {
          subject: {
            id: entity.id,
            name: entity.name,
            level: entity.level,
            entityTypeId: entity.entityTypeId,
            sourceIds: entity.sourceIds,
          },
        }
      : {}),
  };
}

function checkInventory(project, profile, types) {
  const byId = new Map(project.entities.map((e) => [e.id, e]));
  const state = { index: evidenceIndex(project), project };
  const stage = project.context.defaults?.stage ?? "preliminary";
  const item = project.context.discipline + ".equipment";
  const active =
    !profile ||
    (profile.includedItems.includes(item) &&
      !profile.excludedItems.includes(item));
  // The navigation inventory counts whole entities. Parts contribute findings to their published owner.
  const groups = new Map();
  let checked = 0,
    missing = 0;
  for (const e of project.entities) {
    const owner = e.level === "instance" ? e : byId.get(e.ownerId);
    if (owner?.level !== "instance") continue;
    if (
      types.size &&
      !types.has(owner.entityTypeId) &&
      !types.has(e.entityTypeId)
    )
      continue;
    if (!groups.has(owner)) groups.set(owner, []);
    const issues = groups.get(owner);
    if (!active) continue;
    for (const r of catalog[e.entityTypeId]?.requirements ?? []) {
      if (
        r.level !== e.level ||
        !r.stages.includes(stage) ||
        (r.parentTypeId && r.parentTypeId !== owner.entityTypeId)
      )
        continue;
      checked++;
      const issue = checkField(state, e, r);
      if (issue) {
        issues.push(issue);
        missing++;
      }
    }
  }
  return { groups, checked, missing, byId };
}

export function evaluatePresence(
  project,
  { scope: profile, filters = {} } = {},
) {
  const types = new Set(filters.entityTypes ?? []);
  const { groups, checked, missing, byId } = checkInventory(
    project,
    profile,
    types,
  );
  let descriptions;
  const failedEntities = [];
  let unidentified = 0;
  for (const [owner, issues] of groups) {
    if (!owner.entityTypeId) unidentified++;
    if (!issues.length) continue;
    descriptions ??= new EntityDescriptions(project, byId);
    const row = descriptions.describe(owner, issues, catalog);
    failedEntities.push({
      ...row,
      missingAttributes: [...new Set(issues.map((i) => i.item))],
      failureKinds: [...new Set(issues.map((i) => i.failureKind))],
    });
  }
  return {
    profile,
    profileFingerprint: profile ? fingerprint(profile) : null,
    ruleFingerprint,
    catalogFingerprint,
    filters: { entityTypes: [...types], dimensions: ["attribute"] },
    failedEntities,
    diagnostics: project.diagnostics,
    runStatus: project.inventoryComplete ? "COMPLETE" : "PARTIAL",
    summary: {
      candidateEntityCount: groups.size,
      identifiedEntityCount: groups.size - unidentified,
      unidentifiedEntityCount: unidentified,
      passedEntityCount: groups.size - failedEntities.length,
      failedEntityCount: failedEntities.length,
      issueCount: missing,
      checkedRuleCount: checked,
      failedRuleCount: missing,
    },
  };
}
