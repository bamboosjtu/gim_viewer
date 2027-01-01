import { describe, expect, it } from "vitest";
import {
  classifyLineMod,
  parseLineMod,
  parsePowerlineModResult,
} from "../powerlineMod.js";
it("separates empty, unsupported and broken declarations", () => {
  expect(parsePowerlineModResult("  ", "m").status).toBe("empty");
  expect(parsePowerlineModResult("<Device/>", "m").status).toBe("unsupported");
  expect(parsePowerlineModResult("HNum,9999999999", "m").status).toBe("failed");
  expect(parsePowerlineModResult("G,0,1,2,3", "m", "STRING").status).toBe("ok");
});
describe("line MOD format family", () => {
  it("keeps line MOD selection separate from substation XML MOD", () => {
    const line = "KEY=VALUE\nOTHER=2";
    expect(classifyLineMod(line)).toBe("text-key-value");
    expect(parseLineMod(line, "MOD/line.mod").format).toBe("text-key-value");
    expect(classifyLineMod("<Device><Entities /></Device>")).toBeNull();
  });
});
