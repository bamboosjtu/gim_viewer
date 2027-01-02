import { expect, it } from "vitest";
import { indexIfcStep } from "../../parser/indexIfcStep.js";
import { decodeIfcText } from "../../parser/ifcString.js";
import { ifcRepresentationEvidence } from "../ifc/representationEvidence.js";

const scene =
  "DATA;#1=IFCPROJECT('p',$,$,$,$,$,$,$,$);#2=IFCSITE('s',$,'semi;colon',$,$,$,$);";
const plan =
  "#3=IFCANNOTATION('a',$,$,$,$,$,#4);#4=IFCPRODUCTDEFINITIONSHAPE($,$,(#5));" +
  "#5=IFCSHAPEREPRESENTATION(#6,'Annotation','Annotation2D',(#7));" +
  "#6=IFCGEOMETRICREPRESENTATIONCONTEXT($,$,2,$,$,$);#7=IFCGEOMETRICCURVESET((#8));" +
  "#8=IFCPOLYLINE((#9,#10));#9=IFCCARTESIANPOINT((0.,0.));#10=IFCCARTESIANPOINT((1.,2.));";
const inspect = (data: string) =>
  ifcRepresentationEvidence(indexIfcStep(scene + data + "ENDSEC;"));
it("requires complete positive evidence for a non-mesh IFC", () => {
  expect(inspect("").nonMesh).toBe("spatial-only");
  expect(inspect(plan).nonMesh).toBe("plan-annotations");
  expect(inspect(plan.replace("1.,2.", "1.,2.,3.")).nonMesh).toBeUndefined();
  expect(inspect(plan.replace("#9,#10", "#9,#99")).nonMesh).toBeUndefined();
  expect(inspect(plan.replace("Annotation2D", "Brep")).nonMesh).toBeUndefined();
  expect(inspect("#11=IFCWALL('w',$,$,$,$,$,#51);").missing).toEqual([
    { owner: 11, target: 51 },
  ]);
  expect(inspect("invalid;").nonMesh).toBeUndefined();
  expect(() => inspect("#1=IFCPROJECT('duplicate');")).toThrow(/Duplicate/);
});
it("distinguishes UTF-8 and GB18030 while retaining invalid carrier failures", () => {
  expect(decodeIfcText(new TextEncoder().encode("设备")).encoding).toBe(
    "utf-8",
  );
  expect(decodeIfcText(new Uint8Array([0xd6, 0xd0]))).toEqual({
    encoding: "gb18030",
    text: "中",
  });
  expect(() => decodeIfcText(new Uint8Array([0x81]))).toThrow();
});
