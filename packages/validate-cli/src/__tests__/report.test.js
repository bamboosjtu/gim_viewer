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
test("CSV exports one row per issue, preserving raw values and ambiguous logical IFC addresses", () => {
  const r = structuredClone(report);
  const e = r.failedEntities[0],
    issue = e.issues[0],
    ref = r.references[0];
  issue.actual = { raw: '001.0, "名称"\n第二行' };
  issue.referenceIds = [ref.referenceId];
  const rows = parse([...csvLines(r)].join(""), { columns: true });
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.deepEqual(Object.keys(row), columns);
  assert.equal(row.entityId, e.identity.id);
  assert.deepEqual(JSON.parse(row.actual), issue.actual);
  assert.deepEqual(
    JSON.parse(row.references)[0].toLocations.map((l) => l.address.modelId),
    ["ifc_75af9df2ed0cefd6", "ifc_3b6d126470fc10bb"],
  );
});
test("rejects broken summaries, references and issue evidence", () => {
  const bad = structuredClone(report);
  bad.summary.issueCount++;
  assert.throws(() => verifyIssueReport(bad), /汇总/);
  bad.references[0].toLocationIds.push("absent");
  assert.throws(() => verifyIssueReport(bad), /关联/);
  bad.references[0].toLocationIds.pop();
  bad.failedEntities[0].issues[0].evidence[0].locationId = "absent";
  assert.throws(() => verifyIssueReport(bad), /关联/);
});
test("uses the run status and entity findings for CLI exits", () => {
  assert.equal(exitStatus(report), 1);
  assert.equal(exitStatus({ ...report, runStatus: "PARTIAL" }), 3);
  assert.equal(exitStatus({ ...report, runStatus: "FAILED" }), 2);
  assert.equal(
    exitStatus({
      ...report,
      summary: { ...report.summary, failedEntityCount: 0 },
    }),
    0,
  );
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
