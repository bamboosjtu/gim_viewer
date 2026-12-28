import { expect, it } from "vitest";
import { omitIfcOpeningRelations } from "../ifcOpeningPolicy.js";

const encode = (text: string) => new TextEncoder().encode(text);

it("leaves unrelated STEP bytes untouched, including incomplete type names", () => {
  const input = encode("#1=IFCVertex();#2=IFCRELVOIDSELEMEN();#3=IFCRELv");
  const original = input.slice();
  expect(omitIfcOpeningRelations(input)).toBe(0);
  expect(input).toEqual(original);
});

it.each(["IFCRELVOIDSELEMENT", "ifcrelvoidselement", "iFcReLvOidSElemenT"])(
  "keeps lexical and offset checks for %s in a sliced buffer",
  (type) => {
    const prefix = "/* #21=IFCvertex(); */\n#1=IFCPLATE('v;''V');\n";
    const record = "#7 = " + type + "('a',#2,$,$,#1,#9);";
    const input = encode("pad" + prefix + record + "end").subarray(3, -3);
    const seen: unknown[] = [];
    const removed = omitIfcOpeningRelations(
      input,
      () => false,
      (row) => seen.push(row),
      (...span) => seen.push(span),
    );
    expect(removed).toBe(1);
    expect(seen).toEqual([
      [7, prefix.length, prefix.length + record.length],
      { id: 7, host: 1, opening: 9 },
    ]);
    expect(input).toEqual(encode(prefix + " ".repeat(record.length)));
  },
);

it("falls back for dense candidates without accepting quoted or commented relations", () => {
  const prefix = "#2=IFCPLATE('" + "V".repeat(5000) + ";#4=IFCRELVOIDSELEMENT();');";
  const comment = "/* #3=ifcrelvoidselement(); */";
  const record = "#8=ifcrelvoidselement('x',#2,$,$,#1,#9);";
  const input = encode(prefix + comment + record);
  expect(omitIfcOpeningRelations(input, (id) => id === 8)).toBe(0);
  expect(omitIfcOpeningRelations(input)).toBe(1);
  expect(new TextDecoder().decode(input)).toBe(prefix + comment + " ".repeat(record.length));
});
