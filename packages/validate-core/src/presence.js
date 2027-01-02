import { componentSelection, inFilter } from "./componentSelection.js";
import { ruleApplies } from "./applicability.js";
import catalog from "../catalog/v1/entity-coverage.json" with { type: "json" };
import { evidenceIndex, missingAttributeEvidence } from "./evidence.js";
import { fingerprint } from "./identity.js";
import { EntityDescriptions } from "./entityAssessment.js";

const book = "GIM实体属性细度表.xlsx";
const ruleFingerprint = fingerprint(catalog);
const catalogFingerprint = fingerprint(Object.keys(catalog).sort());
export const isKnownEntityType = (id) => Object.hasOwn(catalog, id);
export function presenceTargetTypes(stage) {
  return new Set(
    Object.values(catalog)
      .filter((t) => t.requirements.some((r) => r.stages.includes(stage)))
      .map((t) => t.entityTypeId),
  );
}
function checkField(index, entity, rule) {
  const missing = missingAttributeEvidence(index, entity, rule);
  if (!missing) return;
  const label = rule.item;
  return {
    issueId: fingerprint([entity.id, entity.level, rule.id]),
    failureKind: "RULE_VIOLATION",
    dimension: "attribute",
    item: label,
    message: "缺少属性：" + label,
    ruleId: rule.id,
    sourceRef: { workbook: book, sheet: rule.sheet, row: rule.row },
    expected: "有值",
    actual: null,
    ...missing,
  };
}

function selectedSubjects(project, profile, types, byId, index) {
  const stage = project.context.defaults?.stage ?? "preliminary";
  const item = project.context.discipline + ".equipment";
  const active =
    !profile ||
    (profile.includedItems.includes(item) &&
      !profile.excludedItems.includes(item));
  const select = componentSelection(
    project,
    byId,
    catalog,
    stage,
    types,
    active,
    index,
  );
  return function rulesFor(entity) {
    const part = entity.level === "component";
    if (!part && entity.level !== "instance") return;
    const owner = part ? byId.get(entity.ownerId) : entity;
    if (!inFilter(types, owner, entity)) return;
    if (!active || !entity.entityTypeId || entity.identityCandidates?.length)
      return [];
    if (part) return select(entity, owner).rules;
    return (catalog[entity.entityTypeId]?.requirements ?? []).filter(
      (r) =>
        r.level === "instance" && r.stages.includes(stage) && !r.parentTypeId,
    );
  };
}

export function evaluatePresence(
  project,
  { scope: profile, filters = {} } = {},
) {
  const types = new Set(filters.entityTypes ?? []);
  const byId = new Map(project.entities.map((e) => [e.id, e]));
  let evidence, descriptions;
  const index = () => (evidence ??= evidenceIndex(project));
  const rulesFor = selectedSubjects(project, profile, types, byId, index);
  const failedEntities = [];
  let candidateEntityCount = 0,
    checkedRuleCount = 0,
    issueCount = 0;
  for (const entity of project.entities) {
    const rules = rulesFor(entity);
    if (!rules) continue;
    candidateEntityCount++;
    const issues = [];
    for (const rule of rules) {
      if (!ruleApplies(index(), entity, rule)) continue;
      checkedRuleCount++;
      const issue = checkField(index(), entity, rule);
      if (issue) issues.push(issue);
    }
    if (!issues.length) continue;
    issueCount += issues.length;
    descriptions ??= new EntityDescriptions(project, byId);
    failedEntities.push({
      ...descriptions.describe(entity, issues, catalog),
      missingAttributes: [...new Set(issues.map((i) => i.item))],
      failureKinds: ["RULE_VIOLATION"],
    });
  }
  return {
    profile,
    profileFingerprint: profile ? fingerprint(profile) : null,
    ruleFingerprint,
    catalogFingerprint,
    filters: { entityTypes: [...types], dimensions: ["attribute"] },
    runStatus: "COMPLETE",
    verdict: failedEntities.length ? "FAIL" : "PASS",
    failedEntities,
    summary: {
      candidateEntityCount,
      passedEntityCount: candidateEntityCount - failedEntities.length,
      failedEntityCount: failedEntities.length,
      issueCount,
      checkedRuleCount,
      failedRuleCount: issueCount,
    },
  };
}
