import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import {
  readIfcMetadata,
  withIfcEngine,
  evaluateIfcShape,
  readProjectSnapshot,
  makeReport,
} from "../dist/index.js";

const [golden, secondEdition, assembly] = process.argv.slice(2);
if (!assembly)
  throw Error("Pass the reviewed IFC4 multi-part, IFC2X3 and bound GIM inputs");
globalThis.fetch = () => {
  throw Error("Offline test attempted network access");
};
for (const [i, path] of [golden, secondEdition].entries()) {
  const bytes = await readFile(path),
    sha = createHash("sha256").update(bytes).digest("hex");
  const m = readIfcMetadata(
    bytes.toString("utf8"),
    i ? "B/model.ifc" : "A/model.ifc",
  );
  assert.equal(m.schema, i ? "IFC2X3" : "IFC4");
  const object = i
    ? m.objects.find((o) => o.representationRef !== "$")
    : m.objects.find((o) => o.expressId === 18);
  assert.ok(object);
  const ranges = [];
  for (const coordinated of i ? [false] : [false, true]) {
    await withIfcEngine(bytes, { coordinated }, (api, model, settings) => {
      const shape = evaluateIfcShape(api, model, object, sha, settings);
      assert.equal(shape.availability, "available");
      assert.ok(shape.parts.length);
      assert.equal(shape.unit, "mm");
      ranges.push(shape.range.bounds);
      if (!i) {
        assert.equal(shape.parts.length, 2);
        assert.equal(shape.range.bounds.min[2], 300000);
        assert.equal(shape.range.bounds.max[2], 305000);
        const props = object.propertySets.map((g) => [
          g.applicability,
          g.values[0].raw,
          g.values[0].unit,
        ]);
        assert.deepEqual(props, [
          ["instance", "IFCLENGTHMEASURE(001.20)", "METRE"],
          ["type", "IFCLENGTHMEASURE(6.00)", "METRE"],
        ]);
        const empty = evaluateIfcShape(
          api,
          model,
          m.objects.find((o) => o.expressId === 19),
          sha,
          settings,
        );
        assert.equal(empty.emptyEvidence, "no-source-representation");
      }
    });
  }
  if (!i) assert.deepEqual(ranges[0], ranges[1]);
  console.log(
    JSON.stringify({
      sha,
      schema: m.schema,
      objects: m.objects.length,
      unit: m.lengthUnit,
      frames: ranges.length,
    }),
  );
}
for (const unavailable of [false, true]) {
  const p = await readProjectSnapshot(
      assembly,
      { stage: "construction", modelType: "product" },
      {
        deepEvidence: true,
        ...(unavailable
          ? { assetDirectory: resolve("missing-ifc-engine") }
          : {}),
      },
    ),
    r = makeReport(p, { scope: "substation-basic" });
  assert.equal(r.schemaVersion, 2);
  assert.ok(r.summary.checkedRuleCount > 0);
  assert.ok(
    r.failedEntities.some((entity) =>
      entity.issues.some(
        (issue) =>
          issue.dimension === "geometry" &&
          issue.failureKind !== "RULE_VIOLATION",
      ),
    ),
  );
  if (unavailable)
    assert.ok(
      p.diagnostics.some((d) => d.code === "ifc-backend") &&
        r.runStatus === "PARTIAL",
    );
  else
    assert.ok(
      p.representations.some(
        (g) => g.availability === "available" && g.parts.length === 2,
      ),
    );
  console.log(
    JSON.stringify({
      sha: p.input.sha256,
      provider: p.ifcProvider,
      runStatus: r.runStatus,
      summary: r.summary,
    }),
  );
}
