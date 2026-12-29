import { componentSelection, inFilter } from "./componentSelection.js";
import { reviewValue, valueFingerprint } from "./valueReview.js";
import { reviewCondition, reviewFingerprint } from "./applicability.js";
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
  let label = rule.item;
  if (entity.level === "component" && entity.name) {
    const attribute = rule.item.split("／").at(-1);
    label = entity.name + "／" + attribute;
  }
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
  let index;
  const stage = project.context.defaults?.stage ?? "preliminary";
  const item = project.context.discipline + ".equipment";
  const active =
    !profile ||
    (profile.includedItems.includes(item) &&
      !profile.excludedItems.includes(item));
  // The navigation inventory counts whole entities. Parts contribute findings to their published owner.
  const groups = new Map(),
    reviews = [],
    valueReview = {
      checked: 0,
      rows: [],
      fingerprint: valueFingerprint,
      advisory: true,
    };
  let checked = 0,
    missing = 0;
  const components =
    project.context.discipline === "substation"
      ? componentSelection(
          project,
          byId,
          catalog,
          stage,
          types,
          active,
          () => (index ??= evidenceIndex(project)),
        )
      : null;
  for (const e of project.entities) {
    const owner = e.level === "instance" ? e : byId.get(e.ownerId);
    const selected =
      components && e.level === "component"
        ? components.select(e, owner)
        : null;
    if (owner?.level !== "instance" || !inFilter(types, owner, e)) continue;
    if (!groups.has(owner)) groups.set(owner, { issues: [], checked: 0 });
    const group = groups.get(owner);
    if (!active) continue;
    const rules =
      selected ??
      (catalog[e.entityTypeId]?.requirements ?? []).filter(
        (r) =>
          r.level === e.level &&
          r.stages.includes(stage) &&
          (!r.parentTypeId || r.parentTypeId === owner.entityTypeId),
      );
    for (const r of rules) {
      checked++;
      group.checked++;
      index ??= evidenceIndex(project);
      const issue = checkField(index, e, r);
      const review = reviewCondition(index, e, owner, r, issue);
      if (review) reviews.push(review);
      if (!issue) reviewValue(index, e, owner, r, review, valueReview);
      if (issue) {
        group.issues.push(issue);
        missing++;
      }
    }
  }
  return {
    groups,
    checked,
    missing,
    byId,
    active,
    reviews,
    valueReview,
    componentCoverage: components?.counts,
    componentReview: components?.review,
  };
}

export function evaluatePresence(
  project,
  { scope: profile, filters = {} } = {},
) {
  const types = new Set(filters.entityTypes ?? []);
  const {
    groups,
    checked,
    missing,
    byId,
    active,
    reviews,
    valueReview,
    componentCoverage,
    componentReview,
  } = checkInventory(project, profile, types);
  let descriptions;
  const failedEntities = [];
  let unidentified = 0,
    checkedEntityCount = 0,
    noType = 0,
    unconfigured = 0,
    genericEntityCount = 0;
  for (const [owner, group] of groups) {
    const { issues } = group;
    if (group.checked) checkedEntityCount++;
    else if (active) {
      if (!owner.entityTypeId) noType++;
      else unconfigured++;
    }
    genericEntityCount += Number(owner.recognitionStatus === "generic");
    if (!owner.entityTypeId) unidentified++;
    if (!issues.length) continue;
    descriptions ??= new EntityDescriptions(project, byId);
    const row = descriptions.describe(owner, issues, catalog);
    failedEntities.push({
      ...row,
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
    failedEntities,
    ...advisories(valueReview, reviews),
    ...(componentReview?.rows.length ? { componentReview } : {}),
    diagnostics: project.diagnostics,
    runStatus: project.inventoryComplete ? "COMPLETE" : "PARTIAL",
    summary: {
      candidateEntityCount: groups.size,
      ...(componentCoverage ? { componentCoverage } : {}),
      checkedEntityCount,
      checkedPassedEntityCount: checkedEntityCount - failedEntities.length,
      uncheckedEntityCount: groups.size - checkedEntityCount,
      uncheckedUnidentifiedCount: noType,
      uncheckedNoRuleCount: unconfigured,
      scopeExcludedCount: active ? 0 : groups.size,
      genericEntityCount,
      unidentifiedTemplateCount: project.entities.filter(
        (e) => e.level === "template" && !e.entityTypeId,
      ).length,
      ruleCoverageRate: groups.size ? checkedEntityCount / groups.size : null,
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

function advisories(valueReview, reviews) {
  return {
    ...(valueReview.checked ? { valueReview } : {}),
    ...(reviews.length
      ? {
          applicability: {
            advisory: true,
            fingerprint: reviewFingerprint,
            rows: reviews,
          },
        }
      : {}),
  };
}
