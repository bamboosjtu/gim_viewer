import { expect, it, vi } from "vitest";
import { parseIfcModel, parseIfcModelSegments } from "../ifcModelScan.js";
import { IfcPlacementOffsets } from "../ifcPlacementOffsets.js";

const entry = { modelId: "unit", path: "models/unit.ifc" };
const fields = ["Voltage"];
const statements = [
  "ISO-10303-21; HEADER; FILE_DESCRIPTION(('ignore '';#999=IFCWALL()'''),'2;1'); ENDSEC; DATA;",
  "#501=IFCCARTESIANPOINT((123.,2.,3.));",
  "#22=IFCAXIS2PLACEMENT3D(#501,$,$);",
  "#5555555555=IFCLOCALPLACEMENT($,#22);",
  "#2=IFCBUILDINGSTOREY('st',$,'变电间😃',$,$,$,$,$,.ELEMENT.,4.);",
  "#8=IFCRELCONTAINEDINSPATIALSTRUCTURE('r',$,$,$,(#7,#80),#2);",
  "#32=IFCPROPERTYSINGLEVALUE('Voltage',$,IFCLABEL('110 kV'),$);",
  "#33=IFCPROPERTYSET('ps',$,'实例属性',$,(#32));",
  "#34=IFCRELDEFINESBYPROPERTIES('ia',$,$,$,(#7),#33);",
  "#35=IFCRELDEFINESBYTYPE('ta',$,$,$,(#7),#36);",
  "#36=IFCPROTECTIVEDEVICETYPE('ty',$,'型式',$,$,(#37),$,$,$,.FUSEDISCONNECTOR.);",
  "#37=IFCPROPERTYSET('typ',$,'类型属性',$,(#38));",
  "#38=IFCPROPERTYSINGLEVALUE('Category',$,IFCLABEL('断路器'),$);",
  "#7=IFCPROTECTIVEDEVICE('prod',$,'A;''B',$,$,#5555555555,$,'P1');",
  "/* #901=IFCWALL('x'); */ #80=IFCVENDORITEM('v',$,'自定义',$,$,$,$);",
  "ENDSEC; END-ISO-10303-21;",
];
function comparable({ profile, ...model }: ReturnType<typeof parseIfcModel>) {
  return {
    ...model,
    counters: Object.fromEntries(
      Object.entries(profile).filter(([name]) => !name.endsWith("Ms")),
    ),
  };
}
it("preserves ordered spatial, relationship, placement and property results across statement segments", () => {
  const text = statements.join("");
  const sourceBytes = new TextEncoder().encode(text).length;
  const desktop = parseIfcModel(entry, text, sourceBytes, undefined, fields);
  const observe = vi.fn();
  for (const groupSize of [1, 3, statements.length]) {
    const segments = ["", ""];
    for (let i = 0; i < statements.length; i += groupSize) {
      segments.push(statements.slice(i, i + groupSize).join(""), "");
    }
    const split = parseIfcModelSegments(
      entry,
      segments,
      sourceBytes,
      { onStepScan: observe },
      fields,
    );
    expect(comparable(split)).toEqual(comparable(desktop));
  }
  expect(
    desktop.objects.find((o) => o.expressId === 7)?.placement?.position,
  ).toEqual([123, 2, 3]);
  expect(desktop.objects.some((o) => o.expressId === 80)).toBe(true);
  expect(observe).toHaveBeenCalledTimes(3);
  expect(
    parseIfcModelSegments(entry, [], undefined).profile.rawEntityCount,
  ).toBe(0);
});

it("preserves sparse, duplicate, out-of-order and wide placement addresses", () => {
  const offsets = new IfcPlacementOffsets();
  for (let i = 0; i < 2049; i++) offsets.set(i * 3, i + 1);
  offsets.set(3, 777);
  offsets.set(1, 991);
  offsets.set(2 ** 32 + 10, 888);
  offsets.set(7000, 2 ** 32 + 2000);
  expect(
    [3, 1, 0, 1024 * 3, 2048 * 3, 2 ** 32 + 10, 7000, 60001].map((id) =>
      offsets.get(id),
    ),
  ).toEqual([777, 991, 1, 1025, 2049, 888, 2 ** 32 + 2000, undefined]);
});
