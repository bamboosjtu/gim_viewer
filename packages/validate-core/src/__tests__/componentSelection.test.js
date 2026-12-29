import test from "node:test";
import assert from "node:assert/strict";
import { evaluatePresence } from "../presence.js";
import { componentSelection } from "../componentSelection.js";
import { componentContexts, mismatch } from "../componentContext.js";
import { mechanism } from "../mechanismPreview.js";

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
  value(p, "o", "型号", "宿主型号");
  value(p, "x", "操作机构型式", "弹簧");
  value(p, "x", "型号", "错误区段", "工程信息");
  const q = evaluatePresence(p),
    report = q.componentReview;
  const row = (id) => report.rows.find((r) => r.id === id);
  assert.equal(row("d").matched.length, 1);
  assert.deepEqual(row("x").ancestorTypes, [hgis]);
  assert.equal(row("x").parentTypeId, tank);
  assert.equal(row("x").status, "hostMismatch");
  assert.equal(row("x").phase, "B");
  assert.equal(row("x").preview.fields[0].row, 90);
  assert.deepEqual(report.trial, {
    components: 1,
    checked: 4,
    present: 1,
    missing: 3,
    incomplete: 0,
  });
  const actual = q.failedEntities.flatMap((e) =>
    e.issues.filter((i) => i.subject).map((i) => [i.subject.id, i.ruleId]),
  );
  assert.deepEqual(
    actual,
    report.rows.flatMap((r) => r.matched.map((rule) => [r.id, rule])),
  );
  assert.equal(
    q.summary.componentCoverage.checked,
    report.rows.filter((r) => r.matched.length).length,
  );
  assert(!actual.some(([id]) => id === "x"));
});

test("a second unclassified carrier cannot silently substitute for the root", () => {
  const p = snapshot(sw, [component("part", mechanism, "root", "主刀机构箱")]);
  p.entities[1].sourceIds.push("another");
  const row = evaluatePresence(p).componentReview.rows[0];
  assert.equal(row.state, "missing");
  assert.equal(row.preview.reason, "path");
  assert.deepEqual(row.matched, []);
  p.assemblyRoots = ["root", "another"];
  const anchored = evaluatePresence(p).componentReview.rows[0];
  assert.equal(anchored.state, "complete");
  assert.equal(anchored.parentId, "root");
  assert.equal(anchored.preview.fields.length, 4);
});
test("blade roles and ambiguous, mixed, unknown labels remain distinct", () => {
  const p = snapshot(sw, [
    component("a", mechanism, "root", "主刀电动操作机构箱"),
    component("b", mechanism, "o", "地刀机构箱"),
    component("c", mechanism, "o", "支架及操作机构箱"),
    component("d", mechanism, "o", "主刀与地刀机构"),
    component("e", mechanism, "o", "A相主刀机构箱"),
  ]);
  value(p, "a", "型号", "X");
  value(p, "b", "辅助触点数量（常开）", 0);
  value(p, "e", "相序", "B");
  const result = evaluatePresence(p),
    v = result.componentReview;
  assert.deepEqual(
    v.rows.map((x) => x.preview?.fields?.[0]?.row ?? x.preview?.reason),
    [36, 40, "role", "role", "phase"],
  );
  assert.equal(v.trial.present, 2);
  assert.equal(v.trial.missing, 6);
  assert.equal(v.trial.components, 2);
  p.entities.reverse();
  assert.deepEqual(evaluatePresence(p).componentReview.trial, v.trial);
  p.context.defaults.stage = "preliminary";
  assert.equal(evaluatePresence(p).componentReview.trial.checked, 0);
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
  for (const e of parts) plan.select(e, byId.get(e.ownerId));
  assert.deepEqual(
    plan.review.rows.map((r) => r.status),
    ["checked", "noRule", "untyped", "noRule", "blocked", "unowned"],
  );
  assert.deepEqual(plan.review.rows[0].matched, ["ok"]);
  assert.equal(plan.review.rows[0].skipped[0].reason, "parent");
  assert.equal(plan.review.rows[1].reason, "stage");
  assert.equal(plan.review.rows[3].reason, "noComponentRule");
  assert.equal(
    evaluatePresence(p, { filters: { entityTypes: ["zzz"] } }).summary
      .componentCoverage.excluded,
    parts.length,
  );
  assert.equal(
    evaluatePresence(p, { scope: { includedItems: [], excludedItems: [] } })
      .componentReview.rows[0].reason,
    "scope",
  );
});
