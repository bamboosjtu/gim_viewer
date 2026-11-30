import {verifyIssueReport} from "../../../../contracts/validation-report-v2-links.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Ajv from "ajv";
import { parse } from "csv-parse/sync";
import { reportIndexes, unpackEntityTargets } from "../../../../contracts/validation-report-links.mjs";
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
test("shared example is a valid, fully linked JSON report", () => {
  assert.ok(valid(report), JSON.stringify(valid.errors));
  reportIndexes(report);
  const packed = JSON.parse([...jsonChunks(report)].join(""));
  assert.ok(valid(packed), JSON.stringify(valid.errors));
  assert.equal(packed.results[0].entityId, report.results[0].target.id);
  assert.deepEqual(unpackEntityTargets(packed), report);
  packed.results[0].entityId = "other-entity";
  assert.throws(() => unpackEntityTargets(packed), /实体/);
});
test("CSV round trip preserves original values and both logical IFC addresses", () => {
  const r = structuredClone(report);
  r.results[0].actual.raw = '001.0, "名称"\n第二行';
  const rows = parse([...csvLines(r)].join(""), { columns: true });
  assert.deepEqual(Object.keys(rows[0]), columns);
  assert.equal(rows.length, 2);
  assert.equal(JSON.parse(rows[0].actual).raw, r.results[0].actual.raw);
  const ref = JSON.parse(rows[1].references)[0];
  assert.deepEqual(
    ref.toLocations.map((l) => l.address.expressId),
    [42, 42],
  );
  assert.equal(new Set(ref.toLocations.map((l) => l.address.modelId)).size, 2);
  for (const row of rows) {
    assert.equal(row.inputMagic, r.input.magic);
    assert.equal(row.qualityStatus, "MIXED");
    assert.equal(row.addressContractVersion, r.addressContract.version);
  }
});
test("unknown address contract remains readable; schema and link errors rejected", () => {
  const newer = structuredClone(report);
  newer.addressContract.version = "next";
  delete newer.locations[3].address.expressId;
  assert.ok(valid(newer));
  reportIndexes(newer);
  newer.addressContract.version = "gim-address-v1";
  assert.ok(!valid(newer));
  const bad = structuredClone(report);
  bad.references[0].toLocationIds.push("absent");
  assert.throws(() => reportIndexes(bad));
});
test("failure dominates review; gaps, partial runs and no applicable checks return 3", () => {
  const r = structuredClone(report);
  assert.equal(exitStatus(r), 3);
  r.summary.byStatus.FAIL = 1;
  assert.equal(exitStatus(r), 1);
  r.summary.byStatus.FAIL = 0;
  r.summary.qualityStatus = "PASS";
  r.runStatus = "COMPLETE";
  r.coverage.incompleteScopeIds = [];
  assert.equal(exitStatus(r), 0);
  r.coverage.unidentifiedSourceIds = ["unresolved"];
  assert.equal(exitStatus(r), 3);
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

test("V2 exports one row per issue and rejects broken entity counts and evidence links",async()=>{
 const issues=await json("validation-report-v2.example.json");
 const schema=new Ajv({strict:false}).compile(await json("validation-report-v2.schema.json"));
 assert.ok(schema(issues),JSON.stringify(schema.errors));verifyIssueReport(issues);
 const parsed=JSON.parse([...jsonChunks(issues)].join(""));
 const withoutHierarchy = {...issues, modelHierarchy: undefined};
 assert.ok(!("modelHierarchy" in JSON.parse([...jsonChunks(withoutHierarchy)].join(""))));
 assert.deepEqual(parsed,issues);assert.ok(!("results" in parsed));
 const rows=parse([...csvLines(issues)].join(""),{columns:true});
 assert.equal(rows.length,1);assert.equal(rows[0].entityId,issues.failedEntities[0].identity.id);
 assert.equal(exitStatus(issues),1);assert.equal(exitStatus({...issues,runStatus:"PARTIAL"}),3);
 const invalid=structuredClone(issues);invalid.summary.issueCount++;assert.throws(()=>verifyIssueReport(invalid),/汇总/);
 issues.failedEntities[0].issues[0].evidence[0].locationId="absent";assert.throws(()=>verifyIssueReport(issues),/关联/);
});
