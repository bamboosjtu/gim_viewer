import Ajv from "ajv";
import schema from "../catalog/v1/rule-catalog.schema.json" with { type: "json" };
import authoredCatalog from "../catalog/v1/rules.json" with { type: "json" };
import baseTypes from "../catalog/v1/types.json" with { type: "json" };
import profiles from "../catalog/v1/profiles.json" with { type: "json" };
import { checks, evaluateObservation } from "./checks.js";
import { applicability } from "./applicability.js";
import { addAttributeTypes, attributeRules } from "./attributeCatalog.js";

const catalog = {
  ...authoredCatalog,
  rules: [...authoredCatalog.rules, ...attributeRules],
};
const types = addAttributeTypes(baseTypes);

const validateShape = new Ajv({ allErrors: true }).compile(schema);

function indexById(rows) {
  const indexed = new Map();
  for (const row of rows) {
    if (indexed.has(row.id)) throw new Error("Duplicate ID: " + row.id);
    indexed.set(row.id, row);
  }
  return indexed;
}

function checkBinding(rule, typeIndex, deliveryItems) {
  const type = typeIndex.get(rule.entityTypeId);
  if (
    rule.parentTypeId &&
    (!typeIndex.has(rule.parentTypeId) || rule.targetLevel !== "component")
  )
    return "parentTypeId";
  if (
    type?.discipline !== rule.discipline ||
    !type.levels.includes(rule.targetLevel)
  )
    return "entityTypeId/targetLevel";
  if (!deliveryItems.get(rule.discipline)?.has(rule.applicability.deliveryItem))
    return "applicability.deliveryItem";
  if (
    !Object.hasOwn(checks, rule.check) ||
    checks[rule.check].dimension !== rule.dimension
  )
    return "check";
  if ((rule.reviewStatus === "review-required") !== (rule.check === "review"))
    return "reviewStatus/check";
  if (rule.evidenceRequired.fact !== rule.check) return "evidenceRequired.fact";
  if (
    rule.reviewStatus === "conditional" &&
    !rule.applicability.conditions.length &&
    rule.valueContract?.constraint !== "equipment-polarity"
  )
    return "applicability.conditions";
  if (
    rule.applicability.conditions.some(
      (condition) =>
        !/^!?[a-zA-Z][a-zA-Z0-9_.-]*$/.test(condition) ||
        rule.applicability.conditions.includes("!" + condition),
    )
  )
    return "applicability.conditions";
  return null;
}

function checkExamples(rule, profile) {
  const outcomes = new Set();
  for (const example of rule.examples) {
    const context = {
      stage: rule.applicability.stages[0],
      modelType: rule.applicability.modelTypes[0],
      ...example.context,
    };
    const decision = applicability(rule, context, profile);
    const actual =
      decision === "APPLICABLE"
        ? evaluateObservation(rule, example.observation, context.conditions)
        : decision;
    if (actual !== example.expected) return false;
    outcomes.add(example.expected);
  }
  if (rule.reviewStatus === "review-required")
    return outcomes.has("NEEDS_REVIEW") && outcomes.has("NOT_APPLICABLE");
  if (rule.reviewStatus === "conditional" && !outcomes.has("NEEDS_REVIEW"))
    return false;
  return outcomes.has("PASS") && outcomes.size >= 2;
}

export function validateCatalog(
  bundle = catalog,
  entityTypes = types,
  scopeProfiles = profiles,
) {
  if (!validateShape(bundle)) {
    const errors = validateShape.errors.map(
      (error) => error.instancePath + " " + error.message,
    );
    throw new Error("Invalid rule catalog: " + errors.join(", "));
  }
  const typeIndex = indexById(entityTypes);
  const profileIndex = indexById(scopeProfiles);
  const deliveryItems = new Map();
  for (const profile of profileIndex.values()) {
    const items = deliveryItems.get(profile.discipline) ?? new Set();
    for (const item of [...profile.includedItems, ...profile.excludedItems])
      items.add(item);
    deliveryItems.set(profile.discipline, items);
  }
  const byRuleId = new Map(),
    dispatchRules = [];
  for (const rule of bundle.rules) {
    if (byRuleId.has(rule.ruleId))
      throw new Error("Duplicate ruleId: " + rule.ruleId);
    const invalid = checkBinding(rule, typeIndex, deliveryItems);
    if (invalid) throw new Error(rule.ruleId + ": invalid " + invalid);
    const profile = scopeProfiles.find(
      (row) =>
        row.discipline === rule.discipline &&
        row.includedItems.includes(rule.applicability.deliveryItem),
    );
    if (!checkExamples(rule, profile))
      throw new Error(rule.ruleId + ": invalid examples");
    byRuleId.set(rule.ruleId, rule);
    dispatchRules.push(rule);
    const bound = new Set([rule.entityTypeId]);
    for (const binding of rule.bindings ?? []) {
      const projected = {
        ...rule,
        entityTypeId: binding.entityTypeId,
        sourceRef: { ...rule.sourceRef, ...binding.sourceRef },
      };
      if (
        bound.has(binding.entityTypeId) ||
        checkBinding(projected, typeIndex, deliveryItems)
      )
        throw Error(
          rule.ruleId + ": invalid type binding " + binding.entityTypeId,
        );
      bound.add(binding.entityTypeId);
      dispatchRules.push(projected);
    }
  }
  return {
    rules: bundle.rules,
    dispatchRules,
    byRuleId,
    typeIndex,
    profileIndex,
  };
}

export { catalog, profiles, types };
