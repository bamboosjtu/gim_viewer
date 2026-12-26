import { test } from "node:test";
import assert from "node:assert/strict";
import { readIfcMetadata } from "../../dist/index.js";

test("unsupported IFC schema and malformed DATA never prove absence", () => {
  assert.throws(
    () => readIfcMetadata("FILE_SCHEMA(('IFC5'));", "a.ifc"),
    /schema/,
  );
  assert.throws(
    () => readIfcMetadata("FILE_SCHEMA(('IFC4'));", "a.ifc"),
    /entities/,
  );
});

test("the offline package ships STEP properties without a geometry engine", async () => {
  const api = await import("../../dist/index.js");
  assert.equal("withIfcEngine" in api, false);
  assert.equal("evaluateIfcShape" in api, false);
  const { readdir } = await import("node:fs/promises");
  const files = await readdir(new URL("../../dist/", import.meta.url), { recursive: true });
  assert.ok(files.includes("command.js"));
  assert.ok(!files.some((file) => /web-ifc|\.wasm$/i.test(file)));
});
