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
        r.sourceRef.sheet === "电子式电流互感器",
    )
    .sort((a, b) => a.sourceRef.row - b.sourceRef.row);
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

test("selected design stage fixes the depth while preserving entity-specific conditions", async () => {
  const {contextIndex} = await import("../context.js");
  for (const [stage,modelType] of [["preliminary","generic"],["construction","product"]]) {
    const resolve = contextIndex({context:{designStage:stage,objectContexts:[{
      targetId:"unit", modelType:"assembly", stage:"other", conditions:{dcEquipment:true},
    }]}}, undefined);
    const ctx = resolve({id:"unit",sourceIds:[],discipline:"substation"});
    assert.equal(ctx.stage.value,stage);
    assert.equal(ctx.modelType.value,modelType);
    assert.equal(ctx.conditions.dcEquipment.value,true);
  }
});
