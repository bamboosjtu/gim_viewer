import { expect, it } from "vitest";
import { createIfcModelId, isIfcNavigationObjectType } from "../source.js";
import { decodeIfcString } from "../../parser/parser.js";
it("uses the same archive address for desktop and offline readers", () => {
  expect(createIfcModelId("./MODEL\\A\\model.IFC")).toBe(
    "ifc_75af9df2ed0cefd6",
  );
  expect(createIfcModelId("Model/B/model.ifc")).toBe("ifc_3b6d126470fc10bb");
  expect(isIfcNavigationObjectType("IFCBUILDINGELEMENTPROXY")).toBe(true);
  expect(isIfcNavigationObjectType("IFCPROPERTYSET")).toBe(false);
  expect(isIfcNavigationObjectType("IFCNOTAPRODUCT")).toBe(false);
  expect(decodeIfcString("\\X2\\4E2D\\X0\\")).toBe("中");
  expect(decodeIfcString("\\X4\\0001F600\\X0\\")).toBe("😀");
});
