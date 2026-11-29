import test from "node:test";
import assert from "node:assert/strict";
import { resultIdentity } from "../index.js";

test("stable target and source address separate instances, MOD records and contexts", () => {
  const env = [
    "sha",
    "GIMPKGT",
    "types",
    "rules",
    "1.0.0",
    "gim-address-v1",
    "scope",
  ];
  const rule = {
    ruleId: "rod",
    entityTypeId: "line:TOWER",
    dimension: "geometry",
    item: "R",
  };
  const target = {
    level: "instance",
    id: "tower:cbm/a",
    name: "same",
    sourceIds: ["x", "y"],
  };
  const key = (t = target, c = "generic", r = [0, "R", 7], e = env) =>
    resultIdentity(e, rule, t, c, r);
  assert.equal(key(), key({ ...target, name: "other", sourceIds: ["y", "x"] }));
  assert.notEqual(key(), key({ ...target, id: "tower:cbm/b" }));
  assert.notEqual(key(), key(target, "product"));
  assert.notEqual(key(), key(target, "generic", [1, "R", 7]));
  assert.notEqual(
    key(),
    key(target, "generic", [0, "R", 7], [...env, "other"]),
  );
  assert.notEqual(key(), key({ ...target, level: "template" }));
});
