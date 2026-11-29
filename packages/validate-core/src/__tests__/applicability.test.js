import test from "node:test";
import assert from "node:assert/strict";
import { applicability, profiles, validateCatalog } from "../index.js";

test("freezing a product attribute does not apply it to a generic model", () => {
  const rule = validateCatalog().byRuleId.get(
    "substation.transformer.model.whenProvided",
  );
  assert.equal(
    applicability(
      rule,
      { stage: "construction", modelType: "generic" },
      profiles[0],
    ),
    "NOT_APPLICABLE",
  );
});

test("a stage-independent rule runs when the project stage is unknown", () => {
  const rule = validateCatalog().byRuleId.get(
    "line.tower.instance.nominalHeight.present",
  );
  assert.equal(
    applicability(rule, { modelType: "product" }, profiles[1]),
    "APPLICABLE",
  );
});

test("a reviewed configuration predicate requires explicit object evidence", () => {
  const rule = structuredClone(validateCatalog().rules[0]);
  rule.applicability.conditions = ["installed"];
  const context = { stage: "construction", modelType: "product" };
  assert.equal(applicability(rule, context, profiles[0]), "NEEDS_REVIEW");
  assert.equal(
    applicability(
      rule,
      { ...context, conditions: { installed: false } },
      profiles[0],
    ),
    "NOT_APPLICABLE",
  );
  assert.equal(
    applicability(
      rule,
      { ...context, conditions: { installed: true } },
      profiles[0],
    ),
    "APPLICABLE",
  );
});
