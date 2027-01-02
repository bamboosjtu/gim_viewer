import { verifyIssueReport } from "../../../../contracts/validation-report-links.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Ajv from "ajv";
import { parse } from "csv-parse/sync";
import {
  csvLines,
  columns,
  exitStatus,
  jsonChunks,
  publishReport,
} from "../../dist/index.js";
const json = async (path) =>
  JSON.parse(
    await readFile(
      new URL("../../../../contracts/" + path, import.meta.url),
      "utf8",
    ),
  );
const report = await json("validation-report-v1.example.json");
const valid = new Ajv({ strict: false }).compile(
  await json("validation-report-v1.schema.json"),
);
test("shared v1 example is a linked entity report and streams losslessly", () => {
  assert.ok(valid(report), JSON.stringify(valid.errors));
  verifyIssueReport(report);
  const decoded = JSON.parse([...jsonChunks(report)].join(""));
  assert.deepEqual(decoded, report);
  assert.ok(
    !(
      "modelHierarchy" in
      JSON.parse(
        [...jsonChunks({ ...report, modelHierarchy: undefined })].join(""),
      )
    ),
  );
  assert.ok(!valid({ ...report, schemaVersion: 2 }));
  assert.ok(!valid({ ...report, reportProfile: "local-full" }));
});
test("CSV groups violations by the exact subject and preserves evidence", () => {
  const r = structuredClone(report);
  const e = r.failedEntities[0],
    issue = e.issues[0];
  issue.actual = { raw: '001.0, "名称"\n第二行' };
  e.issues.push({
    ...issue,
    issueId: "issue2",
    item: "生产厂家",
    ruleId: "factory",
    sourceRef: { ...issue.sourceRef, row: 7 },
  });
  e.missingAttributes.push("生产厂家");
  const rows = parse([...csvLines(r)].join(""), { columns: true });
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.deepEqual(Object.keys(row), columns);
  assert.equal(row.entityId, e.identity.id);
  assert.deepEqual(JSON.parse(row.issues), e.issues);
  assert.equal(row.missingAttributes, "设备型号、生产厂家");
  assert.equal(
    JSON.parse(row.attributeSources)[0].sourcePath,
    "FAM/device.fam",
  );
  assert.equal([...csvLines({ ...r, failedEntities: [] })].length, 1);
});
test("rejects broken summaries, uncertainty, non-violations and unlinked evidence", () => {
  const bad = structuredClone(report);
  bad.summary.issueCount++;
  assert.throws(() => verifyIssueReport(bad), /汇总/);
  bad.summary.issueCount--;
  const issue = bad.failedEntities[0].issues[0];
  issue.scopeIds.push("absent");
  assert.throws(() => verifyIssueReport(bad), /关联/);
  issue.scopeIds.pop();
  issue.evidence[0].locationId = "absent";
  assert.throws(() => verifyIssueReport(bad), /关联/);
  for (const extra of [
    { runStatus: "PARTIAL" },
    { verdict: "PASS" },
    { pendingCount: 1 },
    { diagnostics: [] },
    { applicability: { rows: [] } },
    { valueReview: { rows: [] } },
  ])
    assert.ok(!valid({ ...report, ...extra }));
  issue.failureKind = "EVIDENCE_UNAVAILABLE";
  assert.ok(!valid(bad));
});
test("only violations fail a completed run and execution errors are distinct", () => {
  assert.equal(exitStatus(report), 1);
  assert.equal(exitStatus({ ...report, runStatus: "FAILED" }), 2);
  assert.equal(exitStatus({ ...report, runStatus: "PARTIAL" }), 2);
  const pass = {
    ...report,
    verdict: "PASS",
    failedEntities: [],
    scopeCoverage: [],
    locations: [],
    summary: {
      ...report.summary,
      passedEntityCount: 2,
      failedEntityCount: 0,
      issueCount: 0,
      failedRuleCount: 0,
    },
  };
  assert.ok(valid(pass), JSON.stringify(valid.errors));
  verifyIssueReport(pass);
  assert.equal(exitStatus(pass), 0);
});
test("failed or cancelled file publication preserves the previous report", async () => {
  const dir = await mkdtemp(join(tmpdir(), "validate-publish-")),
    out = join(dir, "result.json");
  await writeFile(out, "previous", "utf8");
  await assert.rejects(
    publishReport(report, { out, protectedPaths: [out], format: "json" }),
  );
  await assert.rejects(
    publishReport(report, { out, format: "json", signal: AbortSignal.abort() }),
  );
  assert.equal(await readFile(out, "utf8"), "previous");
});
