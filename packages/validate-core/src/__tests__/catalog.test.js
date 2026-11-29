import test from "node:test";
import assert from "node:assert/strict";
import { catalog, evaluateObservation, validateCatalog } from "../index.js";

test("release runs the registered checks on each rule's examples", () => {
  const { rules, byRuleId } = validateCatalog();
  assert.equal(rules.length, byRuleId.size);
  for (const rule of rules) {
    for (const { observation, expected } of rule.examples) {
      assert.equal(
        evaluateObservation(rule, observation),
        expected,
        rule.ruleId,
      );
    }
  }
});

for (const [field, mutate] of Object.entries({
  ruleId: (bundle) => bundle.rules.push(bundle.rules[0]),
  entityTypeId: (bundle) => (bundle.rules[0].entityTypeId = "missing"),
  check: (bundle) => (bundle.rules[0].check = "unimplemented"),
  sourceRef: (bundle) => delete bundle.rules[0].sourceRef.table,
  applicability: (bundle) => (bundle.rules[0].applicability.stages = ["later"]),
  examples: (bundle) => (bundle.rules[0].examples[0].expected = "FAIL"),
  reviewStatus: (bundle) => (bundle.rules[0].reviewStatus = "review-required"),
})) {
  test("publication rejects invalid " + field, () => {
    const bundle = structuredClone(catalog);
    mutate(bundle);
    assert.throws(() => validateCatalog(bundle), new RegExp(field));
  });
}

test("missing value needs complete scope and an explicit obligation", () => {
  const { byRuleId } = validateCatalog();
  const missing = { state: "missing", complete: true };
  const tower = byRuleId.get("line.tower.instance.nominalHeight.present");
  assert.equal(evaluateObservation(tower, missing), "FAIL");
  assert.equal(
    evaluateObservation(tower, { ...missing, complete: false }),
    "NEEDS_REVIEW",
  );
  assert.equal(
    evaluateObservation(
      byRuleId.get("substation.transformer.model.whenProvided"),
      missing,
    ),
    "NOT_APPLICABLE",
  );
  assert.equal(
    evaluateObservation(
      byRuleId.get("substation.transformer.projectName.present"),
      missing,
    ),
    "NEEDS_REVIEW",
  );
});
