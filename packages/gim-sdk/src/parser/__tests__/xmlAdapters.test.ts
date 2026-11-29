import { describe, expect, it } from "vitest";
import { parseSld } from "../sld.js";
import { parseStd } from "../std.js";
import type { XmlDocument, XmlElement } from "../xml.js";

function element(tagName: string, values: Record<string,string> = {}, children: XmlElement[] = [], textContent=""): XmlElement {
  return {
    tagName,
    textContent,
    outerHTML: `<${tagName} />`,
    getAttribute: (key) => values[key] ?? null,
    removeAttribute: () => {},
    remove: () => {},
    attributes: Object.entries(values).map(([name,value])=>({name,value})),
    children,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
}

function documentWith(root: XmlElement): XmlDocument {
  return { documentElement: root, querySelector: () => null };
}

describe("STD/SLD XML adapter contract", () => {
  it("returns an empty result before invoking the host adapter for empty text", () => {
    const adapter = () => {
      throw new Error("adapter must not run for empty text");
    };
    expect(parseStd("  ", "empty.std", adapter).status).toBe("empty");
    expect(parseSld("", "empty.sld", adapter).status).toBe("empty");
  });

  it("reports an unsupported root through the adapter contract", () => {
    const adapter = () => documentWith(element("BOGUS"));
    expect(parseStd("<BOGUS/>", "bad.std", adapter).status).toBe("unsupported");
    expect(parseSld("<BOGUS/>", "bad.sld", adapter).status).toBe("unsupported");
  });
});

it("indexes STD groups, bays and equipment from the injected source document",()=>{
  const equipment=element("ConductingEquipment",{name:"transformer",gridId:"T1"},[
    element("SubEquipment",{name:"tap",gridId:"tap1"}),element("Parameter",{desc:"rated"},[],"220")]);
  const bay=element("Bay",{name:"bay",gridId:"b1"},[equipment]);
  const level=element("VoltageLevel",{name:"level",gridId:"v1"},[element("Voltage",{unit:"V",multiplier:"k"},[],"220"),
    element("Group",{name:"assembly",gridId:"g1"}),bay]);
  const root=element("STD",{version:"DLT1"},[element("Substation",{name:"station"},[level])]);
  const result=parseStd("<STD/>","topology.std",()=>documentWith(root));
  expect(result.status).toBe("ok");expect(result.gridIdIndex.get("T1")).toBe(result.substation?.voltageLevels[0].bays[0].conductingEquipments[0]);
  expect(result.gridIdIndex.get("g1")?.tag).toBe("Group");
  expect(result.gridIdIndex.get("tap1")?.tag).toBe("SubEquipment");
});

it("resolves nested SLD groups and preserves their drawing addresses",()=>{
  const root=element("svg",{width:"100",height:"80"},[
    element("defs",{},[element("symbol",{id:"coil"})]),
    element("g",{id:"bay",gridId:"b1"},[element("g",{id:"transformer",gridId:"T1"})])
  ]);
  const result=parseSld("<svg/>","drawing.sld",()=>documentWith(root));
  expect(result.status).toBe("ok");expect(result.groups).toHaveLength(1);
  expect(result.gridIdIndex.get("T1")?.path).toBe("bay/transformer");
});
