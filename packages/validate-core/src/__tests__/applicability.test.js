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

test("identically named AC and DC current-transformer cells select disjoint source tables", () => {
  const rows = validateCatalog()
    .dispatchRules.filter(
      (r) =>
        r.entityTypeId === "equipment:electronicta" &&
        r.key === "生产厂家" &&
        ["B.15", "B.16"].includes(r.sourceRef.table),
    )
    .sort((a, b) => a.sourceRef.table.localeCompare(b.sourceRef.table));
  const decisions = (dcEquipment) =>
    rows.map((r) =>
      applicability(
        r,
        {
          stage: "construction",
          modelType: "product",
          conditions: { dcEquipment },
        },
        profiles[0],
      ),
    );
  assert.deepEqual(decisions(true), ["NOT_APPLICABLE", "APPLICABLE"]);
  assert.deepEqual(decisions(false), ["APPLICABLE", "NOT_APPLICABLE"]);
  assert.deepEqual(decisions(undefined), ["NEEDS_REVIEW", "NEEDS_REVIEW"]);
  assert.deepEqual(decisions({ conflict: [false, true] }), [
    "NEEDS_REVIEW",
    "NEEDS_REVIEW",
  ]);
});
