import { describe, expect, it } from "vitest";
import { SourceMatrixDecoder } from "../sourceMatrix.js";
import { isUsableAffineMatrix } from "../affineMatrix.js";
import { parseDev } from "../dev.js";
import { parsePhm } from "../phm.js";

const project = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 12, -3, 8, 1];
const appendix = [0, -1, 0, 12, 1, 0, 0, -3, 0, 0, 1, 8, 0, 0, 0, 1];
const rotation = [0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const turned = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

describe("source matrix layout", () => {
  it("retains native order, transposes the entire appendix matrix and keeps strict internal guards", () => {
    const decoder = new SourceMatrixDecoder();
    expect(decoder.decode(project)).toBe(project);
    expect(decoder.decode(appendix)).toEqual(project);
    expect(isUsableAffineMatrix(appendix)).toBe(false);
    expect(decoder.finish()).toBe("project-column-major");
    expect(decoder.evidence).toMatchObject({ project: 1, appendix: 1 });
  });
  it("resolves early rotations without mutating inputs, and prefers native on conflicting evidence", () => {
    for (const order of [
      [project, appendix],
      [appendix, project],
      [appendix],
      [],
    ]) {
      const decoder = new SourceMatrixDecoder();
      const pending = decoder.decode(rotation);
      for (const values of order) decoder.decode(values);
      decoder.finish();
      expect(pending).toEqual(order.length === 1 ? turned : rotation);
      expect(rotation[1]).toBe(-1);
    }
  });
  it("keeps ambiguous rotations local to the document and honors explicit modes", () => {
    const rows = [
      "SOLIDMODELS.NUM=2",
      "SOLIDMODEL0=a.phm",
      "TRANSFORMMATRIX0=" + rotation,
      "SOLIDMODEL1=b.phm",
      "TRANSFORMMATRIX1=" + appendix,
    ].join("\n");
    expect(
      parseDev(rows, "x.dev").solidModels.map((m) => m.transformMatrix),
    ).toEqual([turned, project]);
    expect(
      parsePhm(rows, "x.phm").solidModels.map((m) => m.transformMatrix),
    ).toEqual([turned, project]);
    const forced = parseDev(rows, "x.dev", { mode: "project-column-major" });
    expect(forced.solidModels[0].transformMatrix).toEqual(rotation);
    expect(forced.sourceDiagnostics?.[0]).toMatchObject({
      kind: "invalid-source-matrix",
      lines: [5],
      values: [appendix.join(",")],
    });
    expect(
      parsePhm(rows, "x.phm", { mode: "a3-21-example" }).solidModels[0]
        .transformMatrix,
    ).toEqual(turned);
  });
  it("keeps mirrored small scales, shear and tiny residuals intact", () => {
    const decoder = new SourceMatrixDecoder();
    const input = [-1e-8, 0, 0, 1e-9, 0.3, 1, 0, 0, 0, 0, 2, 0, 80, 0, 1, 1];
    expect(decoder.decode(input)).toEqual(input);
    expect(
      decoder.decode(input.map((_, i) => input[(i % 4) * 4 + (i >> 2)])),
    ).toEqual(input);
  });
  it("does not repair nonfinite, empty, singular or doubly projective fields", () => {
    const decoder = new SourceMatrixDecoder();
    for (const raw of [
      "1,2",
      "",
      project.join(",").replace("12", "NaN"),
      project.join(",").replace("12", ""),
      "1,0,0,1,0,0,0,1,0,0,0,1,0,0,0,1",
      "1,0,0,7,0,1,0,0,0,0,1,0,3,0,0,1",
    ]) {
      expect(decoder.read(raw)).toBeUndefined();
    }
    expect(decoder.evidence).toEqual({
      project: 0,
      appendix: 0,
      ambiguous: 0,
      invalid: 6,
    });
  });
});
