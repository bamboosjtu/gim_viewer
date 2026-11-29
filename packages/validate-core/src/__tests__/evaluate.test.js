import test from "node:test";
import assert from "node:assert/strict";
import { catalog, evaluateProject, profiles, summarize } from "../index.js";

const type = "line:TOWER";
function entity(id, level = "instance") {
  return {
    id,
    level,
    name: "同名杆塔",
    sourceIds: ["src-" + id],
    entityTypeId: type,
    discipline: "line",
    devices: [],
  };
}
function fixture() {
  return {
    input: { sha256: "a".repeat(64), magic: "GIMPKGT" },
    context: { stage: "construction", modelType: "product" },
    entities: [entity("a")],
    attributes: [],
    representations: [],
    unidentifiedSourceIds: [],
    diagnostics: [],
    scopeCoverage: [
      {
        scopeId: "scope-a",
        sourcePath: "Fam/a.fam",
        entityIds: ["a"],
        carrier: "FAM",
        selector: { section: "工程属性" },
        readStatus: "complete",
        parseStatus: "ok",
        referencesComplete: true,
        referenceIds: [],
        diagnosticIds: [],
      },
    ],
  };
}
const opts = {
  catalog: {
    ...catalog,
    rules: catalog.rules.filter((r) => r.check !== "attributeValue"),
  },
  scope: "line-basic",
  filters: { dimensions: ["attribute"] },
};

test("a shared machine key only needs review when its field cannot be identified", () => {
  const project = fixture();
  project.entities = [
    { ...entity("a", "template"), entityTypeId: "line:STRING" },
  ];
  project.scopeCoverage[0].selector.section = "模板技术属性";
  const results = (fields) => {
    project.attributes = fields.map(([keys, raw], i) => ({
      entityId: "a",
      scopeId: "scope-a",
      locationId: "row" + i,
      keys,
      raw,
    }));
    const report = evaluateProject(project, {
      scope: "line-basic",
      filters: opts.filters,
    });
    return Object.fromEntries(
      report.results
        .filter((r) => r.ruleId.startsWith("line.string.application."))
        .map((r) => [r.item, r.status]),
    );
  };
  assert.deepEqual(
    results([
      [["串用途", "application"], "导线串"],
      [["总质量", "application"], "25"],
    ]),
    { 串用途: "PASS", 总质量: "PASS" },
  );
  assert.deepEqual(results([[["application"], "25"]]), {
    串用途: "NEEDS_REVIEW",
    总质量: "NEEDS_REVIEW",
  });
  assert.deepEqual(results([[["串用途", "总质量"], "25"]]), {
    串用途: "NEEDS_REVIEW",
    总质量: "NEEDS_REVIEW",
  });
  assert.deepEqual(results([[["串用途"], "导线串"]]), {
    串用途: "PASS",
    总质量: "FAIL",
  });
  project.scopeCoverage[0].parseStatus = "partial";
  assert.equal(results([])["总质量"], "NEEDS_REVIEW");
});

test("instance FAM and template FAM retain source keys and separate their owners", () => {
  const p = fixture();
  p.entities.push(entity("tower.dev", "template"));
  p.scopeCoverage.push({
    ...p.scopeCoverage[0],
    scopeId: "tech",
    entityIds: ["tower.dev"],
    selector: { section: "模板技术属性" },
  });
  p.attributes.push(
    {
      entityId: "a",
      scopeId: "scope-a",
      keys: ["呼高", "NOMINALHEIGHT"],
      raw: "12",
      locationId: "instance-field",
    },
    {
      entityId: "tower.dev",
      scopeId: "tech",
      keys: ["计算呼高", "RATEDNOMINALHEIGHT"],
      raw: "12,15",
      locationId: "template-field",
    },
  );
  const rows = evaluateProject(p, opts).results;
  assert.equal(rows.length, 3);
  assert.ok(rows.every((row) => row.status === "PASS"));
  const template = rows.find((row) => row.target.level === "template");
  assert.equal(template.actual.raw, "12,15");
  assert.equal(template.evidence[0].key, "RATEDNOMINALHEIGHT");
});
const height = (report) =>
  report.results.find((r) => r.ruleId.endsWith("nominalHeight.present"));
test("foundation delivery facts control foundation engineering fields separately for each instance", () => {
  const project = fixture();
  project.entities = ["a", "b", "c", "d"].map((id) => ({
    ...entity(id),
    entityTypeId: "line:annex:台阶基础",
  }));
  project.scopeCoverage[0].entityIds = ["a", "b", "c", "d"];
  project.context.objectContexts = [
    { targetId: "a", conditions: { foundationLining: true } },
    { targetId: "b", conditions: { foundationLining: false } },
    { targetId: "d", conditions: { foundationLining: true } },
    { sourceId: "src-d", conditions: { foundationLining: false } },
  ];
  const report = evaluateProject(project, {
    scope: "line-basic",
    filters: opts.filters,
  });
  const rows = report.results.filter(
    (row) => row.ruleId === "attribute.v1/台阶基础/21",
  );
  assert.deepEqual(
    Object.fromEntries(rows.map((row) => [row.target.id, row.status])),
    { a: "FAIL", b: "NOT_APPLICABLE", c: "NEEDS_REVIEW", d: "NEEDS_REVIEW" },
  );
});
test("absence requires complete carrier and correct target section", () => {
  for (const [read, parse, want] of [
    ["complete", "ok", "FAIL"],
    ["complete", "partial", "NEEDS_REVIEW"],
    ["not-read", "not-run", "NEEDS_REVIEW"],
  ]) {
    const snap = fixture(),
      s = snap.scopeCoverage[0];
    s.readStatus = read;
    s.parseStatus = parse;
    const r = evaluateProject(snap, opts);
    assert.equal(height(r).status, want);
    assert.equal(r.runStatus, want === "FAIL" ? "COMPLETE" : "PARTIAL");
  }
  const s = fixture();
  s.scopeCoverage[0].selector.section = "模板技术属性";
  assert.equal(height(evaluateProject(s, opts)).status, "NEEDS_REVIEW");
});
test("typed values retain raw text and conflicting sources cannot certify a value", () => {
  const p = fixture(),
    value = {
      entityId: "a",
      scopeId: "scope-a",
      keys: ["nominalHeight"],
      raw: "012.0",
      unit: "m",
      locationId: "p",
    };
  p.attributes.push(value);
  const r = evaluateProject(p, opts);
  assert.equal(r.summary.qualityStatus, "PASS");
  assert.equal(height(r).actual.raw, "012.0");
  p.attributes.push({ ...value, locationId: "q", raw: "15" });
  assert.equal(height(evaluateProject(p, opts)).status, "NEEDS_REVIEW");
});
test("stage-independent assertion tolerates absent stage; explicit model conflict is localized", () => {
  const p = fixture();
  delete p.context.stage;
  const profile = {
    ...profiles[1],
    objectContexts: [
      { targetId: "a", modelType: "generic" },
      { targetId: "a", modelType: "product" },
    ],
  };
  const r = evaluateProject(p, { ...opts, scope: profile });
  assert.equal(height(r).effectiveContext.modelType.value, "conflict");
  assert.equal(height(r).status, "NEEDS_REVIEW");
  assert.equal(r.runStatus, "COMPLETE");
});
test("template and instance identities ignore display and list order, not object identity", () => {
  const p = fixture(),
    b = entity("b"),
    t = entity("template", "template");
  t.devices = [
    { id: "a", name: "same", entityTypeId: type },
    { id: "b", name: "same", entityTypeId: type },
  ];
  p.entities.push(b, t);
  function ids() {
    return evaluateProject(p, opts).results.map((x) => x.resultId);
  }
  const baseline = ids();
  assert.equal(new Set(baseline).size, 5);
  p.entities.reverse();
  p.entities[1].name = "renamed";
  t.devices.reverse();
  assert.deepEqual(ids(), baseline);
  p.context.objectContexts = [{ targetId: "a", modelType: "generic" }];
  const split = evaluateProject(p, opts).results.filter(
    (x) => x.target.level === "template",
  );
  assert.equal(split.length, 2);
  assert.ok(split.every((x) => x.target.devices.length === 1));
});
test("geometry checks source endpoint evidence, not an available preview", () => {
  const p = fixture();
  p.entities = [entity("t", "template")];
  p.context.modelType = "generic";
  const s = p.scopeCoverage[0];
  Object.assign(s, {
    entityIds: ["t"],
    selector: { section: "P/R:0" },
    carrier: "MOD",
  });
  const evidence = {
    entityId: "t",
    scopeId: s.scopeId,
    key: "R",
    locationId: "r",
    recordAddress: ["mod", 0, "R", 2],
    value: [1, 0],
    complete: true,
  };
  p.representations = [evidence];
  const run = () =>
    evaluateProject(p, {
      scope: "line-basic",
      filters: { dimensions: ["geometry"] },
    }).results[0];
  assert.equal(run().status, "FAIL");
  evidence.complete = false;
  assert.equal(run().status, "NEEDS_REVIEW");
  evidence.key = "preview";
  s.parseStatus = "partial";
  assert.equal(run().status, "NEEDS_REVIEW");
});
test("aggregate counts and quality use individual results", () => {
  assert.equal(summarize([]).qualityStatus, "NEEDS_REVIEW");
  assert.equal(
    summarize([{ status: "PASS" }, { status: "NEEDS_REVIEW" }]).qualityStatus,
    "MIXED",
  );
  assert.equal(
    summarize([{ status: "FAIL" }, { status: "NEEDS_REVIEW" }]).qualityStatus,
    "HAS_FAILURES",
  );
});
