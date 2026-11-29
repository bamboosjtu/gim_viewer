import assert from "node:assert/strict";
import test from "node:test";
import ledger from "../../review/entity-coverage-v1.json" with { type: "json" };
import standard from "../../../gim-sdk/src/semantic/catalog/standardCatalog.json" with { type: "json" };
import parts from "../../../gim-sdk/src/semantic/catalog/catalog.json" with { type: "json" };
import { validateCatalog } from "../index.js";

test("the published ledger covers each original directory row and reconciles every rule binding", () => {
  const c = validateCatalog(),
    recorded = new Set(),
    sheets = new Set(),
    totals = { attribute: 0, geometry: 0 };
  assert.equal(ledger.entries.length, 254);
  assert.equal(
    ledger.entries.filter((e) => e.discipline === "substation").length,
    184,
  );
  assert.equal(
    ledger.entries.filter((e) => e.discipline === "line").length,
    70,
  );
  for (const e of ledger.entries) {
    assert.ok(!sheets.has(e.sheet));
    sheets.add(e.sheet);
    for (const dim of Object.keys(totals)) {
      const part = e[dim],
        visited = new Set();
      totals[dim] += part.count;
      for (const group of part.records) {
        assert.ok(group.sourceRef && group.decision && group.pdfPages.length);
        let count = 0;
        for (const span of group.rows.split(",")) {
          const [first, last] = span.split("-").map(Number);
          for (let n = first; n <= (last ?? first); n++) {
            assert.ok(!visited.has(n));
            visited.add(n);
            count++;
            for (const id of group.ruleIds) {
              assert.ok(c.byRuleId.has(id));
              recorded.add(JSON.stringify([id, e.sheet, n, dim]));
            }
          }
        }
        assert.equal(count, group.count);
        assert.equal(group.decision === "catalog", group.ruleIds.length > 0);
      }
      assert.equal(visited.size, part.directoryCount);
      assert.equal(visited.size, part.count);
    }
  }
  assert.deepEqual(totals, { attribute: 4374, geometry: 1725 });
  const expected = new Set(
    c.dispatchRules
      .filter((r) => r.check !== "attributeValue")
      .map((r) =>
        JSON.stringify([
          r.ruleId,
          r.sourceRef.sheet,
          r.sourceRef.row,
          r.dimension,
        ]),
      ),
  );
  assert.deepEqual(expected, recorded);
  const canonical = new Set([
    ...standard.items.map((x) => x.id),
    ...parts.components.map((x) => "component:" + x.id),
  ]);
  for (const t of c.typeIndex.values())
    if (t.discipline === "substation") assert.ok(canonical.has(t.id), t.id);
});
test("distinct insulator types and conflicted fields have their own dispatch", () => {
  const { dispatchRules } = validateCatalog();
  assert.ok(
    dispatchRules.some(
      (r) =>
        r.entityTypeId === "material:insulatorssring" &&
        r.sourceRef.table === "C.5",
    ),
  );
  const string = dispatchRules.filter((r) => r.entityTypeId === "line:STRING");
  assert.equal(
    string.filter(
      (r) => r.key === "application" && r.reviewStatus === "review-required",
    ).length,
    2,
  );
  assert.deepEqual(
    string.find((r) => r.key === "wirePoint").applicability.modelTypes,
    ["product"],
  );
  assert.ok(string.some((r) => r.dimension === "geometry" && r.key === "G"));
  assert.ok(
    !dispatchRules.some(
      (r) =>
        r.entityTypeId === "line:annex:铁路" && r.check === "closedBoundary",
    ),
  );
});
