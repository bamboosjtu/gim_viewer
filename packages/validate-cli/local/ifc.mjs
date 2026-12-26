import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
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
const project = await readProjectSnapshot(assembly, {
  defaults: { stage: "construction", modelType: "product" },
});
const report = makeReport(project, { scope: "substation-basic" });
assert.equal(report.assessment, "attribute-presence");
assert.ok(report.summary.checkedRuleCount > 0);
assert.ok(project.scopeCoverage.some((scope) => scope.carrier === "IFC"));
console.log(JSON.stringify(report.summary));
