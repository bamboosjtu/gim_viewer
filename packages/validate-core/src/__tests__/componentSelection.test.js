import test from "node:test";
import assert from "node:assert/strict";
import { evaluatePresence } from "../presence.js";
import { componentSelection } from "../componentSelection.js";
import { componentContexts, mismatch } from "../componentContext.js";
import { evidenceIndex } from "../evidence.js";
const mechanism = "component:operating_mechanism_box";

const tank = "equipment:actankbreaker",
  hgis = "equipment:hgis",
  sw = "equipment:acisolatingswitch";
function component(id, entityTypeId, parentId, name = id) {
  return {
    id,
    level: "component",
    name,
    ownerId: "o",
    parentId,
    sourceIds: [id],
    entityTypeId,
    discipline: "substation",
  };
}
function snapshot(ownerType, parts) {
  const owner = {
    id: "o",
    level: "instance",
    entityTypeId: ownerType,
    name: "一号组合",
    sourceIds: ["root", ...parts.map((p) => p.id)],
    discipline: "substation",
  };
  return {
    context: { discipline: "substation", defaults: { stage: "construction" } },
    entities: [...parts, owner],
    inventoryComplete: true,
    attributes: [],
    locations: [],
    references: [],
    scopeCoverage: [],
    diagnostics: [],
    relations: [],
  };
}
function value(p, id, key, raw, section = "设计参数") {
  const k = id + key + raw;
  p.scopeCoverage.push({
    scopeId: k,
    entityIds: [id],
    selector: { section, capability: "fam-attributes" },
    sourcePath: id + ".fam",
    carrier: "FAM",
    readStatus: "complete",
    parseStatus: "ok",
  });
  p.attributes.push({
    entityId: id,
    keys: [key],
    scopeId: k,
    section,
    raw,
    locationId: k,
  });
}
test("one plan is used for both counted and executed rules, preserving whole-only rules", () => {
  const p = snapshot(hgis, [
    component("cb", tank, "root"),
    component("d", "component:density_relay", "cb"),
    component("x", mechanism, "cb", "B相断路器操作机构箱"),
  ]);
  for (const id of ["cb", "d", "x"]) value(p, id, "test", "present");
  const actual = evaluatePresence(p);
  const findings = actual.failedEntities.filter(
    (e) => e.identity.level === "component",
  );
  assert.deepEqual(
    new Set(findings.map((e) => e.identity.id)),
    new Set(["cb", "d"]),
  );
  assert.equal(findings.find((e) => e.identity.id === "d").issues.length, 1);
  const baseline = evaluatePresence(
    snapshot(hgis, [component("cb", tank, "root")]),
  );
  assert.equal(
    actual.summary.checkedRuleCount,
    baseline.summary.checkedRuleCount + 1,
  );
  assert.ok(!("componentReview" in actual));
  assert.ok(!("componentCoverage" in actual.summary));
});

test("a second unclassified carrier cannot silently substitute for the root", () => {
  const p = snapshot(sw, [component("part", mechanism, "root", "主刀机构箱")]);
  const [part, owner] = p.entities;
  owner.sourceIds.push("another");
  const map = new Map(p.entities.map((e) => [e.id, e]));
  const rule = { directParentTypeId: sw };
  const unknown = componentContexts(map)(part, owner);
  assert.equal(unknown.state, "missing");
  assert.equal(mismatch(rule, unknown), "path");
  const anchored = componentContexts(map, ["root", "another"])(part, owner);
  assert.equal(anchored.state, "complete");
  assert.equal(mismatch(rule, anchored), null);
});

test("resolve roles only for enabled rules and use only the local component", () => {
  const parts = [
    component("a", mechanism, "root", "地刀 > 主刀电动操作机构箱"),
    component("b", mechanism, "o", "地刀机构箱"),
    component("c", mechanism, "o", "支架及操作机构箱"),
    component("d", mechanism, "o", "主刀与地刀机构"),
    component("e", mechanism, "o", "主刀机构箱"),
    component("f", mechanism, "o", "操作机构箱"),
  ];
  const p = snapshot(sw, parts);
  value(p, "o", "功能角色", "主刀");
  value(p, "e", "机构角色", "地刀");
  value(p, "f", "功能角色", "主刀");
  const index = evidenceIndex(p);
  const byId = new Map(p.entities.map((e) => [e.id, e]));
  const requirements = ["mainBlade", "earthBlade"].map((role) => ({
    id: role,
    role,
    parentTypeId: sw,
    directParentTypeId: sw,
    level: "component",
    stages: ["construction"],
  }));
  const catalog = { [mechanism]: { requirements } };
  const select = componentSelection(
    p,
    byId,
    catalog,
    "construction",
    new Set(),
    true,
    () => index,
  );
  assert.deepEqual(
    parts.map((e) => select(e, byId.get("o")).rules.map((r) => r.id)),
    [["mainBlade"], ["earthBlade"], [], [], [], ["mainBlade"]],
  );
  const inactive = componentSelection(
    p,
    byId,
    catalog,
    "preliminary",
    new Set(),
    true,
    () => assert.fail("inactive rules must not read attributes"),
  );
  assert.equal(inactive(parts[0], byId.get("o")).reason, "stage");
});
test("paths never recover through foreign or cyclic ancestors; selectors are conjunctive", () => {
  const p = snapshot(hgis, [
    component("a", mechanism, "b"),
    component("b", tank, "a"),
    component("c", mechanism, "none"),
    component("d", mechanism, "foreign"),
    { ...component("foreign", tank, "o"), ownerId: "other" },
  ]);
  const map = new Map(p.entities.map((e) => [e.id, e])),
    ctx = componentContexts(map);
  for (const [id, state] of [
    ["a", "cycle"],
    ["c", "missing"],
    ["d", "foreign"],
  ]) {
    const v = ctx(map.get(id), map.get("o"));
    assert.equal(v.state, state);
    assert.equal(mismatch({ ancestorTypeId: tank }, v), "path");
  }
  const c = {
    ownerTypeId: hgis,
    parentTypeId: tank,
    ancestorTypes: ["carrier", hgis],
    role: "breaker",
    state: "complete",
  };
  const rule = {
    parentTypeId: hgis,
    directParentTypeId: tank,
    ancestorTypeId: "carrier",
    role: "breaker",
  };
  assert.equal(mismatch(rule, c), null);
  for (const [field, reason] of [
    ["parentTypeId", "owner"],
    ["directParentTypeId", "parent"],
    ["ancestorTypeId", "ancestor"],
    ["role", "role"],
  ])
    assert.equal(mismatch({ ...rule, [field]: "unknown" }, c), reason);
});
test("covers every skip bucket, filter precedence, duplicate rule IDs and partial matches", () => {
  const parts = [
    component("1", "one", "o"),
    component("2", "two", "o"),
    component("3", null, "o"),
    component("4", "none", "o"),
    component("5", "one", "o"),
    { ...component("6", "one", "o"), ownerId: "lost" },
  ];
  const p = snapshot(sw, parts);
  p.blockedSources = ["5"];
  const rule = {
    id: "ok",
    level: "component",
    parentTypeId: sw,
    stages: ["construction"],
  };
  const cat = {
    one: {
      requirements: [
        rule,
        rule,
        { ...rule, id: "wrongParent", directParentTypeId: tank },
      ],
    },
    two: {
      requirements: [{ ...rule, id: "wrongStage", stages: ["preliminary"] }],
    },
  };
  const byId = new Map(p.entities.map((e) => [e.id, e]));
  const plan = componentSelection(
    p,
    byId,
    cat,
    "construction",
    new Set(),
    true,
  );
  const results = parts.map((e) => plan(e, byId.get(e.ownerId)));
  assert.deepEqual(
    results.map((r) => r.status),
    ["checked", "noRule", "untyped", "noRule", "blocked", "unowned"],
  );
  assert.deepEqual(results[0].rules, [rule]);
  assert.deepEqual(results[0].skipped, [
    { ruleId: "wrongParent", reason: "parent" },
  ]);
  assert.equal(results[1].reason, "stage");
  assert.equal(results[3].reason, "noComponentRule");
  const filtered = componentSelection(
    p,
    byId,
    cat,
    "construction",
    new Set(["zzz"]),
    true,
  );
  assert.ok(
    parts.every((e) => filtered(e, byId.get(e.ownerId)).reason === "filter"),
  );
  const inactive = componentSelection(
    p,
    byId,
    cat,
    "construction",
    new Set(),
    false,
  );
  assert.equal(inactive(parts[0], byId.get("o")).reason, "scope");
});
