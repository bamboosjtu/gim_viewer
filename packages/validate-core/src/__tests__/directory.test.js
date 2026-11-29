import assert from "node:assert/strict";
import test from "node:test";
import { validateCatalog } from "../index.js";

test("distinct insulator types and conflicted fields have their own dispatch", () => {
  const { dispatchRules } = validateCatalog();
  assert.ok(
    dispatchRules.some(
      (r) =>
        r.entityTypeId === "material:insulatorssring" &&
        r.ruleId === "substation.insulator.name",
    ),
  );
  const string = dispatchRules.filter((r) => r.entityTypeId === "line:STRING");
  assert.equal(
    string.filter(
      (r) =>
        r.key === "application" &&
        r.evidenceRequired.labelsForSharedKey?.includes(r.item),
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
