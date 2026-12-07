import { describe, expect, it } from "vitest";
import { parseCbmResult } from "../cbm.js";
import { parseDevResult } from "../dev.js";
import { parsePhmResult } from "../phm.js";
import { fromSourceDiagnostic } from "../diagnostics.js";

describe("parser diagnostic envelope", () => {
  it("maps source diagnostics to the shared shape and preserves raw values", () => {
    expect(
      fromSourceDiagnostic({
        kind: "invalid-source-matrix",
        path: "DEV/a.dev",
        field: "TRANSFORMMATRIX0",
        lines: [4, 5],
        values: ["1,2", "3,4"],
      }),
    ).toEqual({
      severity: "warning",
      code: "invalid-source-matrix",
      message: "TRANSFORMMATRIX0: invalid-source-matrix",
      path: "DEV/a.dev",
      line: 4,
      rawValue: "1,2 | 3,4",
    });
  });

  it("reports partial/empty status without changing specialized values", () => {
    const cbm = parseCbmResult("ENTITYNAME=a\nENTITYNAME=b", "CBM/a.cbm");
    expect(cbm.status).toBe("partial");
    expect(cbm.diagnostics[0]).toMatchObject({
      code: "ambiguous-field",
      line: 1,
    });
    expect(cbm.value).not.toBeNull();

    expect(parseDevResult("", "DEV/empty.dev").status).toBe("empty");
    expect(parsePhmResult("", "PHM/empty.phm").status).toBe("empty");
  });

  it("distinguishes malformed KEY=VALUE input from a legal empty source", () => {
    const garbage = "PK\u0003\u0004not-a-cbm\u0000";
    for (const [parse, path, code] of [
      [parseCbmResult, "CBM/broken.cbm", "cbm-malformed-line"],
      [parseDevResult, "DEV/broken.dev", "dev-malformed-line"],
      [parsePhmResult, "PHM/broken.phm", "phm-malformed-line"],
    ] as const) {
      const result = parse(garbage, path);
      expect(result.status).toBe("failed");
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({ severity: "error", code, path, line: 1 }),
      );
    }
    expect(parseCbmResult("", "CBM/empty.cbm").status).toBe("empty");
    const mixed = parseCbmResult(
      "ENTITYNAME=project\nnot-a-row",
      "CBM/mixed.cbm",
    );
    expect(mixed.status).toBe("partial");
    expect(mixed.value?.malformedLineCount).toBe(1);
  });

  it.each([
    ["TYPE=GIS", "type", "GIS"],
    ["BASEFAMILY=unit.fam", "baseFamily", "unit.fam"],
    ["SYMBOLNAME=断路器", "symbolName", "断路器"],
  ])(
    "keeps usable DEV metadata from %s without geometry",
    (line, field, value) => {
      const path = "DEV/metadata.dev";
      expect(parseDevResult(line, path)).toMatchObject({
        status: "ok",
        value: { isEmpty: true, [field]: value },
      });
      expect(parseDevResult(`${line}\nbad row`, path)).toMatchObject({
        status: "partial",
        value: { isEmpty: true, [field]: value },
        diagnostics: [{ code: "dev-malformed-line", path, line: 2 }],
      });
    },
  );
});
