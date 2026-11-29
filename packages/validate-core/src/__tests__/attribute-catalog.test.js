import assert from "node:assert/strict";
import test from "node:test";
import data from "../../catalog/v1/attribute-coverage.json" with { type: "json" };
import authored from "../../catalog/v1/rules.json" with { type: "json" };
import ledger from "../../review/entity-coverage-v1.json" with { type: "json" };
import {
  validateCatalog,
  evaluateProject,
  evaluateObservation,
} from "../index.js";

test("all consolidated attribute rows have exactly one executable or deferred disposition", () => {
  const expected = new Set();
  for (const entity of ledger.entries)
    for (const group of entity.attribute.records)
      for (const span of group.rows.split(",")) {
        const [first, last] = span.split("-").map(Number);
        for (let row = first; row <= (last ?? first); row++)
          expected.add(JSON.stringify([entity.sheet, row]));
      }
  const authoredRows = new Set();
  for (const rule of authored.rules.filter(
    (r) => r.dimension === "attribute",
  )) {
    authoredRows.add(
      JSON.stringify([rule.sourceRef.sheet, rule.sourceRef.row]),
    );
    for (const binding of rule.bindings ?? [])
      authoredRows.add(
        JSON.stringify([binding.sourceRef.sheet, binding.sourceRef.row]),
      );
  }
  for (const row of authoredRows) assert.ok(expected.delete(row), row);
  const { byRuleId } = validateCatalog();
  for (const [sheet, row] of data.rows) {
    assert.ok(expected.delete(JSON.stringify([sheet, row])), sheet + ":" + row);
    assert.ok(byRuleId.has("attribute.v1/" + sheet + "/" + row));
  }
  for (const [, sheet, row, reason, proof] of data.deferred) {
    assert.ok(reason);
    assert.ok(expected.delete(JSON.stringify([sheet, row])), sheet + ":" + row);
    assert.ok(
      proof.field &&
        proof.sourceRef &&
        proof.sourceMatch &&
        proof.primaryBlocker,
      sheet + ":" + row,
    );
    assert.ok(
      proof.requiredEvidence.length &&
        proof.requiredEvidence.every((need) => need.kind && need.detail),
      sheet + ":" + row,
    );
  }
  const refCoords = new Set(
    data.referenceRows.map(([, sheet, row]) => JSON.stringify([sheet, row])),
  );
  const knownCoords = new Set([
    ...authoredRows,
    ...data.rows.map(([s, n]) => JSON.stringify([s, n])),
    ...data.deferred.map(([, s, n]) => JSON.stringify([s, n])),
  ]);
  for (const [, sheet, row, ref] of data.referenceRows) {
    assert.ok(expected.delete(JSON.stringify([sheet, row])));
    assert.ok(ref.sourceRef && ref.pdfPages.length && ref.field);
    assert.ok(
      ["scope-note", "outside-subtype", "shared-field"].includes(ref.kind),
    );
    if (ref.kind === "shared-field") assert.ok(ref.targets.length);
    for (const target of ref.targets) {
      assert.ok(
        knownCoords.has(JSON.stringify(target)) &&
          !refCoords.has(JSON.stringify(target)),
      );
    }
  }
  assert.equal(expected.size, 0);
  assert.deepEqual(data.supportingWorkbooks.length, 2);
  for (const { rows } of data.supportingWorkbooks) {
    assert.ok(rows.some((r) => r[4] === "mapped"));
    assert.ok(rows.every((r) => r[4] !== "field-context"));
  }
  const voltage = data.supportingWorkbooks[1].rows.find(
    (r) => r[2] === "3" && r[3] === "电压等级 a",
  );
  assert.ok(voltage[5].some(([sheet]) => sheet === "交流接地开关"));
  assert.ok(voltage[5].some(([sheet]) => sheet === "油浸式变压器"));
});

test("deferred requirements preserve distinct source, owner, and conditional evidence gaps", () => {
  const find = (sheet, field) =>
    data.deferred.find(
      (row) => row[1] === sheet && row[4].fieldKey === field,
    )[4];
  const wirePoint = find("间隔棒_2", "wirePoint");
  assert.deepEqual(wirePoint.pdfPages, [23]);
  assert.deepEqual(wirePoint.partialRuleIds, [
    "attribute.v1/间隔棒_2/10/layout",
  ]);
  assert.match(wirePoint.requiredEvidence[0].detail, /从 0.*从 1/);
  assert.match(
    wirePoint.requiredEvidence[1].detail,
    /DEV\.BASEFAMILY.*wirePoint/,
  );
  const wallSteel = find("基础_2", "wallSteelGrade");
  assert.match(wallSteel.requiredEvidence[0].detail, /实例 CBM\.BASEFAMILY/);
  assert.match(wallSteel.requiredEvidence[1].detail, /有护壁/);
});

test("spacer layout validates coordinates and adjacent numbering independently of the disputed origin", () => {
  const { byRuleId } = validateCatalog();
  const rule = byRuleId.get("attribute.v1/间隔棒_2/10/layout");
  const status = (value) =>
    evaluateObservation(rule, { state: "found", complete: true, value });
  assert.equal(status("0,1,-2,3；1,4,5,6"), "PASS");
  assert.equal(status("1,1,-2,3;2,4,5,6"), "PASS");
  assert.equal(status("1,1,2x,3"), "FAIL");
  assert.equal(status("1,1,2,3;3,1,2,3"), "FAIL");
  assert.equal(status("1,1,2"), "FAIL");
  assert.equal(
    evaluateObservation(rule, { state: "missing", complete: false }),
    "NEEDS_REVIEW",
  );
  for (const [sheet, row] of data.partialRows) {
    assert.ok(data.deferred.some(([, s, n]) => s === sheet && n === row));
    assert.ok(byRuleId.has("attribute.v1/" + sheet + "/" + row + "/layout"));
  }
});

test("additional engineering rules run against their confirmed scope and keep deferred coverage visible", () => {
  const entityTypeId = "line:annex:房屋";
  const scope = {
    scopeId: "s",
    entityIds: ["house"],
    carrier: "FAM",
    selector: { section: "地物属性" },
    readStatus: "complete",
    parseStatus: "ok",
    referencesComplete: true,
    referenceIds: [],
    diagnosticIds: [],
  };
  const project = {
    input: { sha256: "a".repeat(64), magic: "GIMPKGT" },
    context: { modelType: "product", stage: "construction" },
    entities: [
      {
        id: "house",
        level: "instance",
        discipline: "line",
        entityTypeId,
        sourceIds: [],
        devices: [],
      },
      {
        id: "tower",
        level: "instance",
        discipline: "line",
        entityTypeId: "line:TOWER",
        sourceIds: [],
        devices: [],
      },
    ],
    scopeCoverage: [scope],
    attributes: [
      {
        entityId: "house",
        scopeId: "s",
        keys: ["屋顶类型", "roofType"],
        raw: "3",
        locationId: "field",
      },
    ],
    diagnostics: [],
    references: [],
    representations: [],
    unidentifiedSourceIds: [],
  };
  const report = evaluateProject(project, {
    scope: "line-basic",
    filters: { dimensions: ["attribute"] },
  });
  assert.equal(
    report.results.find((r) => r.ruleId === "attribute.v1/房屋/5").status,
    "FAIL",
  );
  assert.ok(
    report.coverage.deferredAttributeRequirements.some(
      (x) => x.entityTypeId === "line:TOWER",
    ),
  );
});

test("optional scalar placeholders retain their sentinel and defer supplier-provided values", () => {
  const rule = validateCatalog().dispatchRules.find(
    (r) => r.ruleId === "attribute.v1/铁路/6",
  );
  assert.ok(rule);
  const status = (value) =>
    evaluateObservation(rule, { state: "found", complete: true, value });
  assert.equal(status("0"), "PASS");
  assert.equal(status("/"), "NOT_APPLICABLE");
  assert.equal(status("—"), "NOT_APPLICABLE");
  assert.equal(status("制造厂提供"), "NEEDS_REVIEW");
  assert.equal(status("12x"), "FAIL");
});

test("multi-axis shape and component assertions preserve dimensional arity and parent binding", () => {
  const { byRuleId } = validateCatalog();
  const dimensions = byRuleId.get("attribute.v1/干式变压器/26");
  assert.equal(
    evaluateObservation(dimensions, {
      state: "found",
      value: "1×2×3",
      complete: true,
    }),
    "PASS",
  );
  assert.equal(
    evaluateObservation(dimensions, {
      state: "found",
      value: "1×2",
      complete: true,
    }),
    "FAIL",
  );
  const component = byRuleId.get("attribute.v1/交流接地开关/38");
  assert.deepEqual(
    [component.entityTypeId, component.parentTypeId],
    ["component:operating_mechanism_box", "equipment:acgroundswitch"],
  );
});

test("shared engineering tables keep recommendations separate from optional fields", () => {
  const { byRuleId } = validateCatalog();
  const dispatchCode = byRuleId.get("attribute.v1/交流接地开关/57");
  const phase = byRuleId.get("attribute.v1/交流接地开关/58");
  assert.deepEqual(
    [dispatchCode.evidenceRequired.section, phase.sourceRef.table],
    ["工程属性", "3"],
  );
  const missing = { state: "missing", complete: true };
  assert.equal(evaluateObservation(dispatchCode, missing), "NOT_APPLICABLE");
  assert.equal(evaluateObservation(phase, missing), "NEEDS_REVIEW");
});

test("only the spacer table supplies the no-parameter diameter sentinel", () => {
  const { byRuleId } = validateCatalog();
  const status = (id, value) =>
    evaluateObservation(byRuleId.get(id), {
      state: "found",
      complete: true,
      value,
    });
  assert.equal(status("attribute.v1/间隔棒_2/5", "0"), "PASS");
  assert.equal(status("attribute.v1/防振锤/5", "0"), "FAIL");
  assert.equal(status("attribute.v1/防振锤/5", "10.00-15.00"), "PASS");
});

test("B.30 accepts the printed rated-current pair only in its HGIS equipment field", () => {
  const { byRuleId } = validateCatalog();
  const whole = byRuleId.get("attribute.v1/组合电器 HGIS/13");
  const part = byRuleId.get("attribute.v1/组合电器 GIS/36");
  const value = (raw) => ({ state: "found", complete: true, value: raw });
  assert.equal(evaluateObservation(whole, value("4000/5000")), "PASS");
  assert.equal(evaluateObservation(whole, value("4000")), "PASS");
  assert.equal(evaluateObservation(whole, value("4000/x")), "FAIL");
  assert.equal(
    evaluateObservation(whole, value("4000/5000/6000")),
    "NEEDS_REVIEW",
  );
  assert.equal(evaluateObservation(part, value("4000/5000")), "FAIL");
});

test("table 3 polarity distinguishes a blank non-DC field from an unproved carrier", () => {
  const rule = validateCatalog().dispatchRules.find(
    (r) => r.entityTypeId === "equipment:acgroundswitch" && r.key === "极性",
  );
  const observed = (state, value, complete, dcEquipment) =>
    evaluateObservation(rule, { state, value, complete }, { dcEquipment });
  assert.equal(observed("missing", null, true, false), "PASS");
  assert.equal(observed("missing", null, false, false), "NEEDS_REVIEW");
  assert.equal(observed("found", "+", true, false), "FAIL");
  assert.equal(observed("found", "-", true, true), "PASS");
  assert.equal(
    observed("found", "0", true, { conflict: [true, false] }),
    "NEEDS_REVIEW",
  );
});

test("construction headings and arrester tables use the intended owner", () => {
  const { dispatchRules } = validateCatalog();
  const forType = (id) => dispatchRules.filter((r) => r.entityTypeId === id);
  const windows = forType("construction:window").filter(
    (r) => r.sourceRef.table === "D.18",
  );
  assert.ok(
    windows.some(
      (r) =>
        r.key === "名称" &&
        r.applicability.conditions.includes("buildingContext"),
    ),
  );
  for (const [id, allowed, other] of [
    ["equipment:dcarrester", "B.85", "B.86"],
    ["equipment:filterarrester", "B.86", "B.85"],
  ]) {
    assert.ok(
      forType(id).some(
        (r) => r.sourceRef.table === allowed && r.key === "设备型号",
      ),
    );
    assert.ok(!forType(id).some((r) => r.sourceRef.table === other));
  }
});

test("shared bushing cells bind all four typed components only under the cited transformer", () => {
  const rules = validateCatalog().dispatchRules.filter(
    (r) => r.ruleId === "attribute.v1/油浸式变压器/44",
  );
  assert.deepEqual(rules.map((r) => r.entityTypeId).sort(), [
    "component:hv_bushing",
    "component:lv_bushing",
    "component:mv_bushing",
    "component:neutral_bushing",
  ]);
  assert.ok(
    rules.every(
      (r) =>
        r.targetLevel === "component" &&
        r.parentTypeId === "equipment:oilimmersedtransformer",
    ),
  );
});
