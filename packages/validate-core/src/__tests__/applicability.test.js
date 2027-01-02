import test from "node:test";
import assert from "node:assert/strict";
import { evaluatePresence } from "../presence.js";
function run(type, fields) {
  const p = {
    context: { discipline: "substation", defaults: { stage: "construction" } },
    inventoryComplete: true,
    entities: [
      {
        discipline: "substation",
        level: "instance",
        entityTypeId: type,
        id: "a",
        sourceIds: ["a"],
      },
    ],
    relations: [],
    locations: [],
    diagnostics: [],
    scopeCoverage: [
      {
        scopeId: "s",
        carrier: "FAM",
        readStatus: "complete",
        parseStatus: "ok",
        selector: { section: "设计参数" },
        entityIds: ["a"],
      },
    ],
    attributes: fields.map(([key, raw, entityId = "a"], i) => ({
      entityId,
      scopeId: "s",
      locationId: "l" + i,
      keys: [key],
      raw,
    })),
  };
  return evaluatePresence(p);
}
const fieldsOf = (type, fields) =>
  run(type, fields).failedEntities.flatMap((e) => e.missingAttributes);
test("project-dependent phase requirements do not become unconditional by stage", () => {
  for (const type of [
    "equipment:groupbattery",
    "equipment:oilimmersedtransformer",
  ])
    for (const fields of [
      [],
      [["额定电压", "DC48V"]],
      [["额定电压", "AC220V"]],
    ])
      assert.ok(!fieldsOf(type, fields).includes("相序"));
});
test("cable requirements only apply with affirmative local evidence", () => {
  const check = (fields) =>
    fieldsOf("material:cable", fields).filter((x) =>
      ["电压", "载流量"].includes(x),
    );
  for (const fields of [
    [],
    [["类别", "光缆"]],
    [
      ["类别", "电力电缆"],
      ["供电导体", "否"],
    ],
    [["类别", "电力电缆", "other"]],
  ])
    assert.deepEqual(check(fields), []);
  assert.deepEqual(check([["类别", "电力电缆"]]), ["电压", "载流量"]);
});
test("supplier condition needs an explicit, consistent declaration on this object", () => {
  const check = (fields) =>
    fieldsOf("material:usteel", fields).includes("物料编码");
  assert.equal(check([]), false);
  assert.equal(check([["供货方式", "乙供"]]), false);
  assert.equal(check([["供货方式", "甲供"]]), true);
  assert.equal(
    check([
      ["供货方式", "甲供"],
      ["采购方式", "乙供"],
    ]),
    false,
  );
});
test("value hints and uncertainty are not formal findings", () => {
  const result = run("material:plug", [["孔数", "5"]]);
  assert.ok(!fieldsOf("material:plug", [["孔数", "5"]]).includes("孔数"));
  for (const key of [
    "diagnostics",
    "valueReview",
    "applicability",
    "pendingCount",
  ])
    assert.ok(!(key in result));
});
